"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.rustArchitectureFamilies = exports.collectRustArchitectureFacts = void 0;
const syntax_1 = require("../syntax");
const attributes_1 = require("./attributes");
const calls_1 = require("./calls");
const items_1 = require("./items");
const module_metrics_1 = require("./module-metrics");
const signatures_1 = require("./signatures");
const support_1 = require("./support");
const type_paths_1 = require("./type-paths");
const EMPTY_DOC = { hasDoc: false };
const TYPE_PARAM_OWNERS = new Set([
    "function_item", "function_signature_item", "struct_item", "enum_item",
    "union_item", "type_item", "impl_item", "trait_item",
]);
const itemInfo = (parent) => {
    const items = new Map();
    const inner = [];
    let inherited = false;
    let pending = [];
    let pendingDocs = [];
    for (const node of parent.namedChildren) {
        if (node.type === "inner_attribute_item") {
            inner.push(node);
            inherited ||= (0, attributes_1.isPositiveCfgTest)((0, attributes_1.attrContent)(node));
        }
        else if (node.type === "attribute_item")
            pending.push(node);
        else if (node.type === "line_comment" || node.type === "block_comment") {
            if ((0, attributes_1.isOuterDocNode)(node))
                pendingDocs.push(node);
        }
        else {
            const anchor = [...pending, ...pendingDocs]
                .sort((left, right) => left.startPosition.row - right.startPosition.row || left.startPosition.column - right.startPosition.column)[0];
            items.set(node, {
                cfgTest: inherited || pending.some((attribute) => (0, attributes_1.isPositiveCfgTest)((0, attributes_1.attrContent)(attribute))),
                doc: (0, attributes_1.collectDocInfo)([...pending, ...pendingDocs], "outer"),
                outer: pending,
                ...(anchor === undefined ? {} : { anchor }),
            });
            pending = [];
            pendingDocs = [];
        }
    }
    return { inner, items };
};
const implHeader = (node) => {
    const brace = node.text.indexOf("{");
    const raw = (brace < 0 ? node.text : node.text.slice(0, brace)).replace(/^\s*impl\s*/u, "").replace(/\s+/gu, " ").trim();
    return raw === "" ? undefined : raw;
};
/** Collects one fact bundle per selected captured Rust file; it does not read the host filesystem. */
const collectRustArchitectureFacts = (parser, context, options) => context.sourceModules.map(({ filePath }) => {
    const source = context.files.text(filePath);
    if (source === undefined)
        return { declarations: [], filePath, limits: [(0, support_1.familyLimit)(`Rust source ${filePath} was not captured.`)], members: [], sites: [] };
    const lineStarts = [0];
    for (let index = 0; index < source.length; index += 1)
        if (source[index] === "\n")
            lineStarts.push(index + 1);
    const sourceOffset = ({ row, column }) => lineStarts[row] + column;
    const limits = [];
    const declarations = [];
    const members = [];
    const sites = [];
    try {
        return (0, syntax_1.withParsedRust)(parser, context, filePath, (root) => {
            if (root.hasError)
                limits.push((0, support_1.familyLimit)(`Rust syntax recovery in ${filePath} may hide architectural facts.`));
            const module = (0, module_metrics_1.computeModuleMetrics)(root, source, options);
            const visit = (node, frame, outer = [], doc = EMPTY_DOC, parent, grandparent, siteAnchor, inTypeSubtree = false, itemAnchor) => {
                if (["attribute_item", "inner_attribute_item", "line_comment", "block_comment", "token_tree"].includes(node.type))
                    return;
                const info = itemInfo(node);
                const innerCfgTest = info.inner.some((attribute) => (0, attributes_1.isPositiveCfgTest)((0, attributes_1.attrContent)(attribute)));
                (0, attributes_1.parseAttributes)(info.inner, filePath, frame.owner, frame.ownerIdentity, frame.inCfgTest || innerCfgTest, sites, limits);
                const itemTest = outer.some((attribute) => (0, attributes_1.isPositiveCfgTest)((0, attributes_1.attrContent)(attribute)));
                const resetParams = node.type === "mod_item" || (node.type === "function_item" && frame.functionName !== undefined);
                const nextParams = resetParams ? new Set() : new Set(frame.typeParams);
                if (TYPE_PARAM_OWNERS.has(node.type))
                    for (const param of (0, type_paths_1.collectTypeParams)(node))
                        nextParams.add(param);
                let current = { ...frame, inCfgTest: frame.inCfgTest || itemTest || innerCfgTest, typeParams: nextParams };
                let currentOwner = frame.owner;
                let currentOwnerIdentity = frame.ownerIdentity;
                let currentScope = frame.scopePath;
                let currentModulePath = frame.modulePath;
                if (node.type === "mod_item") {
                    const moduleName = (0, support_1.ownName)(node);
                    const body = node.childForFieldName("body");
                    if (moduleName !== undefined) {
                        const modPath = [...frame.modulePath, moduleName];
                        const modScope = [...frame.scopePath, moduleName];
                        const modOwner = modScope.join(".");
                        const identityLine = node.startPosition.row + 1;
                        const identityColumn = node.startPosition.column + 1;
                        const modIdentity = (0, support_1.declarationIdentity)(modOwner, identityLine, identityColumn);
                        const visibility = (0, support_1.visibilityOf)(node);
                        const modDoc = body === null ? doc : (0, attributes_1.mergeDocInfo)(doc, (0, attributes_1.collectDocInfo)(body.namedChildren, "inner"));
                        declarations.push({ ...(0, support_1.spanOf)(node, filePath, options?.attributeAnchoredSpans ? itemAnchor : undefined), ...modDoc,
                            exported: !frame.inImpl && visibility === "pub", identity: modIdentity, identityColumn, identityLine,
                            inCfgTest: current.inCfgTest, inline: body !== null, kind: "module", modulePath: modPath.join("::"),
                            ...(frame.modulePathKnown === false || frame.inBlock === true ? { modulePathKnown: false } : {}), name: moduleName,
                            ...(frame.owner === undefined ? {} : { parentQualifiedName: frame.owner }),
                            ...(frame.ownerIdentity === undefined ? {} : { parentIdentity: frame.ownerIdentity }),
                            qualifiedName: modOwner, visibility });
                        if (body !== null) {
                            currentModulePath = modPath;
                            currentScope = modScope;
                            currentOwner = modOwner;
                            currentOwnerIdentity = modIdentity;
                            current = { ...current, modulePathKnown: frame.modulePathKnown !== false && frame.inBlock !== true };
                        }
                    }
                }
                else if ((0, support_1.isNamedFunction)(node)) {
                    const name = (0, support_1.ownName)(node);
                    if (name !== undefined) {
                        const qualifiedName = [...currentScope, name].join(".");
                        const identityLine = node.startPosition.row + 1;
                        const identityColumn = node.startPosition.column + 1;
                        const identity = (0, support_1.declarationIdentity)(qualifiedName, identityLine, identityColumn);
                        const signature = (0, signatures_1.rustFunctionSignature)(node);
                        const visibility = (0, support_1.visibilityOf)(node);
                        declarations.push({ ...(0, support_1.spanOf)(node, filePath, options?.attributeAnchoredSpans ? itemAnchor : undefined), ...doc,
                            exported: !frame.inImpl && visibility === "pub", identity, identityColumn, identityLine, inCfgTest: current.inCfgTest,
                            kind: "function", modulePath: currentModulePath.join("::"),
                            ...(current.modulePathKnown === false ? { modulePathKnown: false } : {}), name,
                            ...(currentOwner === undefined ? {} : { parentQualifiedName: currentOwner }),
                            ...(currentOwnerIdentity === undefined ? {} : { parentIdentity: currentOwnerIdentity }), qualifiedName,
                            ...(signature === undefined ? {} : { signature }), visibility });
                        currentOwner = qualifiedName;
                        currentOwnerIdentity = identity;
                        currentScope = [...currentScope, name];
                        current = { ...current, functionName: name, inLoop: false, owner: qualifiedName, ownerIdentity: identity, scopePath: currentScope };
                    }
                }
                else if (node.type === "impl_item" || node.type === "trait_item") {
                    const isImpl = node.type === "impl_item";
                    const name = isImpl ? implHeader(node) : (0, support_1.ownName)(node);
                    if (name !== undefined) {
                        const declName = isImpl ? `impl ${name}` : name;
                        currentScope = [...currentScope, declName];
                        const qualifiedName = currentScope.join(".");
                        currentOwner = qualifiedName;
                        const identityLine = node.startPosition.row + 1;
                        const identityColumn = node.startPosition.column + 1;
                        currentOwnerIdentity = (0, support_1.declarationIdentity)(qualifiedName, identityLine, identityColumn);
                        const visibility = isImpl ? "private" : (0, support_1.visibilityOf)(node);
                        declarations.push({ ...(0, support_1.spanOf)(node, filePath, options?.attributeAnchoredSpans ? itemAnchor : undefined), ...doc,
                            exported: !isImpl && !frame.inImpl && visibility === "pub", identity: currentOwnerIdentity, identityColumn, identityLine,
                            inCfgTest: current.inCfgTest, kind: isImpl ? "impl" : "trait",
                            modulePath: currentModulePath.join("::"), ...(current.modulePathKnown === false ? { modulePathKnown: false } : {}), name: declName,
                            ...(frame.owner === undefined ? {} : { parentQualifiedName: frame.owner }),
                            ...(frame.ownerIdentity === undefined ? {} : { parentIdentity: frame.ownerIdentity }),
                            qualifiedName, visibility });
                        current = { ...current, inImpl: isImpl, memberContext: true, owner: currentOwner, ownerIdentity: currentOwnerIdentity, scopePath: currentScope };
                    }
                }
                else {
                    const itemDecl = (0, items_1.collectItemDeclaration)(node, current, doc, current.inCfgTest, filePath, itemAnchor, options, declarations, members, sites, limits);
                    if (itemDecl !== undefined) {
                        currentOwner = itemDecl.qualifiedName;
                        currentOwnerIdentity = itemDecl.identity;
                        currentScope = [...currentScope, itemDecl.name];
                        current = { ...current, owner: currentOwner, ownerIdentity: currentOwnerIdentity, scopePath: currentScope };
                    }
                }
                const inCfgTest = current.inCfgTest;
                (0, attributes_1.parseAttributes)(outer, filePath, currentOwner, currentOwnerIdentity, inCfgTest, sites, limits);
                if (!inTypeSubtree)
                    (0, type_paths_1.collectHostTypePaths)(node, current, filePath, sites);
                if (node.type === "function_item" && !frame.memberContext && frame.functionName === undefined &&
                    outer.some((attribute) => (0, attributes_1.attrPath)((0, attributes_1.attrContent)(attribute)) === "ignore") &&
                    (inCfgTest || outer.some((attribute) => { const path = (0, attributes_1.attrPath)((0, attributes_1.attrContent)(attribute)); return path === "test" || path.endsWith("::test"); }))) {
                    const ignored = outer.find((attribute) => (0, attributes_1.attrPath)((0, attributes_1.attrContent)(attribute)) === "ignore");
                    const functionName = (0, support_1.ownName)(node);
                    if (ignored !== undefined && functionName !== undefined) {
                        const content = (0, attributes_1.attrContent)(ignored);
                        const value = (0, attributes_1.attrStringValue)(ignored);
                        sites.push({ ...(0, support_1.spanOf)(ignored, filePath), functionName, inCfgTest, kind: "ignored-test",
                            ...(currentOwner === undefined ? {} : { ownerQualifiedName: currentOwner }),
                            ...(currentOwnerIdentity === undefined ? {} : { ownerIdentity: currentOwnerIdentity }),
                            ...(value === undefined ? {} : { reason: value }) });
                        if (content.includes("=") && value === undefined)
                            limits.push((0, support_1.familyLimit)(`Unsupported ignored-test reason in ${filePath}.`, ["site:ignored-test"]));
                    }
                }
                const unsafe = (0, support_1.hasUnsafeModifier)(node);
                if (unsafe !== undefined) {
                    const unsafeKind = node.type === "unsafe_block" ? "block" : node.type === "impl_item" ? "impl" : node.type === "trait_item" ? "trait" : "fn";
                    const identityStart = siteAnchor ?? outer[0] ?? node;
                    const spanStart = options?.attributeAnchoredSpans ? itemAnchor ?? identityStart : identityStart;
                    sites.push({ ...(0, support_1.spanOf)(node, filePath, spanStart), identityColumn: identityStart.startPosition.column + 1,
                        identityLine: identityStart.startPosition.row + 1, inCfgTest, kind: "unsafe",
                        ...(currentOwner === undefined ? {} : { ownerQualifiedName: currentOwner }),
                        ...(currentOwnerIdentity === undefined ? {} : { ownerIdentity: currentOwnerIdentity }), unsafeKind });
                }
                (0, calls_1.collectCallSite)(node, parent, grandparent, siteAnchor, outer, current, currentOwner, currentOwnerIdentity, filePath, source, sourceOffset, sites);
                if (node.hasError && node !== root)
                    limits.push((0, support_1.familyLimit)(`Recovered Rust subtree in ${filePath} may omit ${node.type} facts.`));
                const children = itemInfo(node);
                for (const child of node.namedChildren) {
                    if (["attribute_item", "inner_attribute_item", "line_comment", "block_comment", "token_tree"].includes(child.type))
                        continue;
                    let childLoop = current.inLoop;
                    if (node.type === "function_item")
                        childLoop = false;
                    else if (node.type === "while_expression" || node.type === "loop_expression")
                        childLoop = true;
                    else if (node.type === "for_expression") {
                        const body = node.childForFieldName("body");
                        childLoop = (body !== null && (0, support_1.sameNode)(child, body)) || current.inLoop;
                    }
                    const item = children.items.get(child);
                    const childFrame = { ...current, inCfgTest: current.inCfgTest || item?.cfgTest === true, inLoop: childLoop,
                        ...(node.type === "block" ? { inBlock: true } : {}),
                        ...(node.type === "impl_item" || node.type === "trait_item" ? { scopePath: currentScope } : {}),
                        ...(node.type === "mod_item" ? { inImpl: false, memberContext: false, modulePath: currentModulePath, owner: currentOwner, ownerIdentity: currentOwnerIdentity, scopePath: currentScope } : {}),
                    };
                    const expressionStatementAnchor = node.type === "expression_statement" && (0, support_1.sameNode)(child, node.namedChildren[0] ?? child) ? outer[0] : undefined;
                    visit(child, childFrame, item?.outer ?? [], item?.doc ?? EMPTY_DOC, node, parent, expressionStatementAnchor, (0, type_paths_1.childInTypeSubtree)(node, child, inTypeSubtree), item?.anchor);
                }
            };
            visit(root, { inCfgTest: false, inLoop: false, memberContext: false, modulePath: [], modulePathKnown: true, scopePath: [], typeParams: new Set() });
            return { declarations, filePath, limits, members, module, sites };
        });
    }
    catch (error) {
        return { declarations, filePath, limits: [(0, support_1.familyLimit)(error instanceof Error ? error.message : String(error))], members, sites };
    }
});
exports.collectRustArchitectureFacts = collectRustArchitectureFacts;
exports.rustArchitectureFamilies = support_1.allFamilies;
