"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.addRustArchitecture = void 0;
const support_1 = require("../rust/architecture/support");
const schema_1 = require("./schema");
const familyLimit = (detail, file, families) => {
    const limit = { detail, kind: "not-collected", location: { file }, provider: "rust" };
    return [limit, families];
};
const SUBKINDS = {
    const: "variable", enum: "enum", function: "function", impl: "implementation", module: "namespace",
    static: "variable", struct: "class", trait: "interface", type: "type", union: "class",
};
const declarationKey = (file, identity) => `${file}#${identity}`;
const declarationLocationKey = (file, line, column) => `${file}#${line}:${column}`;
const siteIdentityOf = (file, line, column, endLine, endColumn) => `${file}#${line}:${column}:${endLine}:${endColumn}`;
const moduleMetricAttrs = (metrics) => ({
    hasDoc: metrics.hasDoc,
    ...(metrics.docHidden === undefined ? {} : { docHidden: metrics.docHidden }),
    lineCount: metrics.lineCount, prodLineCount: metrics.prodLineCount, prodCodeLineCount: metrics.prodCodeLineCount,
    ...(metrics.rawProdLineCount === undefined ? {} : { rawProdLineCount: metrics.rawProdLineCount }),
    hasUseAfterItem: metrics.hasUseAfterItem,
    ...(metrics.firstUseAfterItemLine === undefined ? {} : { firstUseAfterItemLine: metrics.firstUseAfterItemLine }),
});
const declarationAttrs = (decl, targetFile, moduleCfgTest, modulePath) => ({
    hasDoc: decl.hasDoc, ...(decl.docHidden === undefined ? {} : { docHidden: decl.docHidden }),
    inCfgTest: decl.inCfgTest || moduleCfgTest, visibility: decl.visibility,
    ...(decl.signature === undefined ? {} : { signature: decl.signature }),
    ...(decl.inline === undefined ? {} : { inline: decl.inline }),
    ...(targetFile === undefined ? {} : { targetFile }),
    ...(decl.modulePathKnown === false || modulePath === undefined ? {} : {
        modulePath: [modulePath, decl.modulePath].filter(Boolean).join("::"),
    }),
    ...(decl.kind === "const" || decl.kind === "static" ? { itemKind: decl.kind } : {}),
    ...(decl.typeText === undefined ? {} : { typeText: decl.typeText }),
    ...(decl.hasInitializer === undefined ? {} : { hasInitializer: decl.hasInitializer }),
    ...(decl.initializerKind === undefined ? {} : { initializerKind: decl.initializerKind }),
    ...(decl.initializerType === undefined ? {} : { initializerType: decl.initializerType }),
    ...(decl.valuePath === undefined ? {} : { valuePath: decl.valuePath }),
});
const memberAttrs = (member, moduleCfgTest) => ({
    hasDoc: member.hasDoc, ...(member.docHidden === undefined ? {} : { docHidden: member.docHidden }),
    inCfgTest: member.inCfgTest || moduleCfgTest, memberKind: member.kind,
    ...(member.visibility === undefined ? {} : { visibility: member.visibility }),
    ...(member.typeText === undefined ? {} : { typeText: member.typeText }),
    ...(member.variantKind === undefined ? {} : { variantKind: member.variantKind }),
    ...(member.discriminant === undefined ? {} : { discriminant: member.discriminant }),
});
const siteAttrs = (siteFact, moduleCfgTest) => {
    const attrs = {};
    if (siteFact.callKind !== undefined)
        attrs.callKind = siteFact.callKind;
    if (siteFact.inLoop !== undefined)
        attrs.inLoop = siteFact.inLoop;
    if (siteFact.inCfgTest !== undefined || moduleCfgTest)
        attrs.inCfgTest = Boolean(siteFact.inCfgTest) || moduleCfgTest;
    if (siteFact.enclosingFunction !== undefined)
        attrs.enclosingFunction = siteFact.enclosingFunction;
    if (siteFact.unsafeKind !== undefined)
        attrs.unsafeKind = siteFact.unsafeKind;
    if (siteFact.attributeKind !== undefined)
        attrs.attributeKind = siteFact.attributeKind;
    if (siteFact.attributeSpan !== undefined) {
        const { column, endColumn, endLine, filePath, line } = siteFact.attributeSpan;
        attrs.attributeSpan = { column, endColumn, endLine, file: filePath, line };
    }
    if (siteFact.lintNames !== undefined)
        attrs.lintNames = [...siteFact.lintNames];
    if (siteFact.lintName !== undefined)
        attrs.lintName = siteFact.lintName;
    if (siteFact.inner !== undefined)
        attrs.inner = siteFact.inner;
    if (siteFact.reason !== undefined)
        attrs.reason = siteFact.reason;
    if (siteFact.functionName !== undefined)
        attrs.functionName = siteFact.functionName;
    if (siteFact.typeContext !== undefined)
        attrs.typeContext = siteFact.typeContext;
    if (siteFact.writtenType !== undefined)
        attrs.writtenType = siteFact.writtenType;
    if (siteFact.isTypeParameter !== undefined)
        attrs.isTypeParameter = siteFact.isTypeParameter;
    if (siteFact.kind === "type-reference")
        attrs.resolved = false;
    if (siteFact.initializerKind !== undefined)
        attrs.initializerKind = siteFact.initializerKind;
    if (siteFact.initializerType !== undefined)
        attrs.initializerType = siteFact.initializerType;
    if (siteFact.fieldName !== undefined)
        attrs.fieldName = siteFact.fieldName;
    if (siteFact.index !== undefined)
        attrs.index = siteFact.index;
    if (siteFact.valuePath !== undefined)
        attrs.valuePath = siteFact.valuePath;
    return attrs;
};
/** Add Rust declarations, members, module metrics and owned sites without resolving call targets. */
const addRustArchitecture = (tree, facts, sourceTree) => {
    const modules = new Map(tree.entities.filter(({ kind }) => kind === "module").map((entity) => [entity.location.file, entity]));
    const sourceModules = new Map((sourceTree?.modules ?? []).map((mod) => [mod.filePath, mod]));
    const sourceDeclarations = new Map();
    const sourceDeclarationsByLocation = new Map();
    const sourceEntities = new Map(tree.entities.filter(({ kind }) => kind === "declaration").map((entity) => [entity.id, entity]));
    for (const entity of tree.entities.filter(({ kind }) => kind === "declaration")) {
        const key = declarationKey(entity.location.file, entity.qualifiedName ?? entity.name ?? "");
        sourceDeclarations.set(key, [...(sourceDeclarations.get(key) ?? []), entity]);
    }
    for (const mod of sourceTree?.modules ?? [])
        for (const declaration of mod.ast.declarations) {
            const line = declaration.identityLine ?? declaration.line;
            const column = declaration.identityColumn ?? declaration.column;
            const name = declaration.qualifiedName ?? declaration.name;
            const entity = sourceEntities.get((0, schema_1.idOf)("rust", "declaration", mod.filePath, name, line, column));
            if (entity !== undefined)
                sourceDeclarationsByLocation.set(declarationLocationKey(mod.filePath, line, column), entity);
        }
    const moduleMetricsByFile = new Map();
    const replacements = new Map();
    const owners = new Map();
    const entities = [];
    for (const fact of facts) {
        if (fact.module !== undefined)
            moduleMetricsByFile.set(fact.filePath, fact.module);
        const moduleCfgTest = modules.get(fact.filePath)?.attrs?.allReachableViaCfgTest === true;
        const submoduleTargets = sourceModules.get(fact.filePath)?.submoduleTargets;
        for (const declaration of fact.declarations) {
            const { identityColumn, identityLine } = declaration;
            const existing = sourceDeclarationsByLocation.get(declarationLocationKey(fact.filePath, identityLine, identityColumn));
            const qualifiedName = declaration.parentQualifiedName === undefined && declaration.modulePath === ""
                ? declaration.name : declaration.qualifiedName;
            const targetFile = declaration.kind === "module" && declaration.inline !== true
                ? submoduleTargets?.[`${identityLine}:${identityColumn}`] : undefined;
            const entity = {
                attrs: declarationAttrs(declaration, targetFile, moduleCfgTest, sourceModules.get(fact.filePath)?.modulePath),
                certainty: "syntax", exported: declaration.exported,
                id: (0, schema_1.idOf)("rust", "declaration", fact.filePath, qualifiedName, identityLine, identityColumn),
                kind: "declaration", location: { column: declaration.column, endColumn: declaration.endColumn, endLine: declaration.endLine,
                    file: fact.filePath, line: declaration.line }, name: declaration.name, provider: "rust",
                ...(qualifiedName === declaration.name ? {} : { qualifiedName }), subkind: SUBKINDS[declaration.kind],
            };
            if (existing !== undefined)
                replacements.set(existing.id, entity);
            owners.set(declarationKey(fact.filePath, declaration.identity), entity);
            entities.push(entity);
        }
        for (const member of fact.members) {
            const entity = {
                attrs: memberAttrs(member, moduleCfgTest), certainty: "syntax",
                id: (0, schema_1.idOf)("rust", "member", fact.filePath, member.qualifiedName, member.line, member.column),
                kind: "member", location: { column: member.column, endColumn: member.endColumn, endLine: member.endLine,
                    file: fact.filePath, line: member.line }, name: member.name, provider: "rust",
                qualifiedName: member.qualifiedName, subkind: member.kind,
            };
            owners.set(declarationKey(fact.filePath, member.identity), entity);
            entities.push(entity);
        }
    }
    const relations = [];
    const contain = (owner, child) => {
        relations.push({ certainty: "syntax", from: owner.id, kind: "contains", location: child.location, provider: "rust", resolved: true, to: child.id });
    };
    const parentOf = (file, parentIdentity, parentQualifiedName) => (parentIdentity === undefined ? undefined : owners.get(declarationKey(file, parentIdentity))) ??
        (parentQualifiedName === undefined ? undefined : sourceDeclarations.get(declarationKey(file, parentQualifiedName))?.[0]) ??
        modules.get(file);
    for (const fact of facts) {
        for (const declaration of fact.declarations) {
            const entity = owners.get(declarationKey(fact.filePath, declaration.identity));
            const parent = parentOf(fact.filePath, declaration.parentIdentity, declaration.parentQualifiedName);
            if (parent !== undefined)
                contain(parent, entity);
        }
        for (const member of fact.members) {
            const entity = owners.get(declarationKey(fact.filePath, member.identity));
            const parent = parentOf(fact.filePath, member.parentIdentity, member.parentQualifiedName);
            if (parent !== undefined)
                contain(parent, entity);
        }
    }
    const sites = [];
    const initializerSites = new Map();
    const siteEntries = [];
    for (const fact of facts) {
        const moduleCfgTest = modules.get(fact.filePath)?.attrs?.allReachableViaCfgTest === true;
        for (const siteFact of fact.sites) {
            const { column, endColumn, endLine, filePath, kind, line } = siteFact;
            const site = {
                attrs: siteAttrs(siteFact, moduleCfgTest), certainty: "syntax",
                id: (0, schema_1.siteIdOf)("rust", kind, filePath, siteFact.identityLine ?? line, siteFact.identityColumn ?? column, endLine, endColumn), kind: "site",
                location: { column, endColumn, endLine, file: filePath, line }, provider: "rust", subkind: kind,
                ...(siteFact.text === undefined ? {} : { text: siteFact.text }),
            };
            sites.push(site);
            siteEntries.push({ fact: siteFact, site });
            if (kind === "initializer")
                initializerSites.set(siteIdentityOf(filePath, line, column, endLine, endColumn), site);
        }
    }
    for (const { fact: siteFact, site } of siteEntries) {
        const owner = (siteFact.parentSiteIdentity === undefined ? undefined : initializerSites.get(siteFact.parentSiteIdentity)) ??
            parentOf(siteFact.filePath, siteFact.ownerIdentity, siteFact.ownerQualifiedName);
        if (owner !== undefined)
            contain(owner, site);
    }
    const limits = [...tree.limits];
    const limitFamilies = new Map(tree.limitFamilies ?? []);
    for (const fact of facts)
        for (const limit of fact.limits) {
            const [entry, families] = familyLimit(limit.detail, fact.filePath, limit.families);
            limits.push(entry);
            limitFamilies.set(entry, families);
        }
    const entitiesWithReplacements = tree.entities.flatMap((entity) => {
        if (replacements.has(entity.id))
            return [];
        if (entity.kind !== "module")
            return [entity];
        const metrics = moduleMetricsByFile.get(entity.location.file);
        return [metrics === undefined ? entity : { ...entity, attrs: { ...entity.attrs, ...moduleMetricAttrs(metrics) } }];
    });
    const rewrittenRelations = tree.relations.flatMap((relation) => {
        const replacedParent = replacements.get(relation.to ?? "");
        if (replacedParent !== undefined && relation.kind === "contains")
            return [];
        const replacedChild = replacements.get(relation.from);
        return [{ ...relation, from: replacedChild?.id ?? relation.from,
                ...(replacedParent === undefined ? {} : { to: replacedParent.id, location: replacedParent.location }) }];
    });
    return {
        ...tree,
        collected: new Set([...tree.collected, ...support_1.allFamilies]),
        entities: [...entitiesWithReplacements, ...entities, ...sites],
        limitFamilies,
        limits,
        relations: [...rewrittenRelations, ...relations],
    };
};
exports.addRustArchitecture = addRustArchitecture;
