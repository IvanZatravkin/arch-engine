"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.resolvePythonCalls = void 0;
const builtins_1 = require("./builtins");
const types_1 = require("./types");
const relationBase = (site, provider) => ({
    certainty: "syntax", from: site.id, kind: "calls", location: site.location, provider,
});
const failed = (site, provider, text, reason, detail, candidateCount) => ({
    ...relationBase(site, provider),
    attrs: { reason, ...(detail === undefined ? {} : { detail }), ...(candidateCount === undefined ? {} : { candidateCount }) },
    resolved: false,
    toText: text,
});
const external = (site, provider, text) => ({
    ...relationBase(site, provider), attrs: { reason: "external" }, external: true, resolved: true, toText: text,
});
const resolveSymbol = (site, provider, text, symbol) => {
    if (symbol.outcome === "external")
        return external(site, provider, text);
    if (symbol.outcome === "failed") {
        return failed(site, provider, text, symbol.reason, symbol.detail, symbol.candidateCount);
    }
    return {
        ...relationBase(site, provider),
        attrs: {
            targetFile: symbol.targetFile, targetName: symbol.targetName,
            targetQualifiedName: symbol.qualifiedName ?? symbol.targetName,
        },
        resolved: true,
        to: symbol.entityId,
    };
};
const resolveEntity = (site, provider, file, name, entity) => ({
    ...relationBase(site, provider),
    attrs: { targetFile: file, targetName: entity.name ?? name, targetQualifiedName: entity.qualifiedName ?? entity.name ?? name },
    resolved: true,
    to: entity.id,
});
const declarationAt = (entitiesByFile, file, binding) => (entitiesByFile.get(file) ?? []).filter((entity) => entity.kind === "declaration" && (entity.subkind === "function" || entity.subkind === "class") &&
    entity.name === binding.name && entity.location.line === binding.startLine && entity.location.column === binding.startColumn);
const lookupBinding = (scopes, startId, name) => {
    let scope = scopes.get(startId);
    let nonlocalOnly = false;
    while (scope !== undefined) {
        if (nonlocalOnly && scope.kind === "module")
            return undefined;
        if (scope.globals.includes(name)) {
            const module = scopes.get("module");
            const bindings = module?.bindings.filter((binding) => binding.name === name) ?? [];
            return module === undefined || bindings.length === 0 ? undefined : { scope: module, bindings };
        }
        if (scope.nonlocals.includes(name)) {
            nonlocalOnly = true;
            scope = scope.parentId === null ? undefined : scopes.get(scope.parentId);
            while (scope !== undefined && scope.kind !== "function" && scope.kind !== "lambda") {
                scope = scope.parentId === null ? undefined : scopes.get(scope.parentId);
            }
            continue;
        }
        if (scope.kind !== "class" || scope.id === startId) {
            const bindings = scope.bindings.filter((binding) => binding.name === name);
            if (bindings.length > 0)
                return { scope, bindings };
        }
        if (scope.kind === "module")
            return undefined;
        scope = scope.parentId === null ? undefined : scopes.get(scope.parentId);
    }
    return undefined;
};
const moduleStarApplies = (scope, bindings, order) => {
    if (scope.kind !== "module" || scope.lastStarImportOrder < 0 ||
        (order !== undefined && order < scope.lastStarImportOrder))
        return false;
    const latest = bindings.filter((binding) => !binding.conditional && binding.kind !== "del")
        .reduce((current, binding) => current === undefined || binding.order > current.order ? binding : current, undefined);
    return latest === undefined ? bindings.length === 0 : latest.order < scope.lastStarImportOrder;
};
const chooseBinding = (scope, bindings, attribute = false, order) => {
    if (moduleStarApplies(scope, bindings, order))
        return { reason: "star-import" };
    const targets = bindings.filter((binding) => binding.kind === "def" || binding.kind === "class" || binding.kind === "import");
    const writes = bindings.some((binding) => binding.kind === "assign" || binding.kind === "del" || binding.kind === "loop");
    if (targets.length > 0 && writes)
        return { reason: "reassigned" };
    if (targets.some((binding) => binding.conditional))
        return { reason: "conditional-import" };
    const unconditional = targets.filter((binding) => !binding.conditional);
    if (unconditional.length > 1)
        return attribute && unconditional.every(({ kind }) => kind === "import")
            ? { binding: unconditional[0] } : { reason: "ambiguous", candidateCount: unconditional.length };
    if (unconditional.length === 1)
        return { binding: unconditional[0] };
    if (bindings.some((binding) => binding.kind === "param" || binding.kind === "loop" || binding.kind === "assign" ||
        (scope.kind !== "module" && binding.kind === "del"))) {
        return { reason: "dynamic", detail: "call target is a local variable or parameter" };
    }
    return { reason: "unresolved" };
};
const boundImports = (index, scopeId, name) => index?.bindings.filter((binding) => binding.scopeId === scopeId && binding.boundName === name) ?? [];
const importFailure = (site, provider, text, binding) => {
    if (binding.kind === "conditional")
        return failed(site, provider, text, "conditional-import", binding.detail);
    if (binding.kind === "reassigned")
        return failed(site, provider, text, "reassigned", binding.detail);
    if (binding.kind === "ambiguous")
        return failed(site, provider, text, "ambiguous", binding.detail, binding.candidateCount);
    if (binding.kind === "unresolved")
        return failed(site, provider, text, "unresolved", binding.detail);
    return undefined;
};
const resolveBareImport = (site, provider, meta, scopeId, name, index, entries) => {
    const imports = boundImports(index, scopeId, name);
    const fromImport = entries.some((entry) => entry.scopeId === scopeId && entry.boundName === name && entry.kind === "from");
    if (imports.length > 1 && !fromImport &&
        imports.every((binding) => binding.kind === "module" || binding.kind === "external")) {
        return failed(site, provider, meta.text, "unresolved");
    }
    if (imports.length !== 1) {
        return failed(site, provider, meta.text, imports.length > 1 ? "ambiguous" : "unresolved", imports.length > 1 ? "multiple resolved import bindings" : undefined, imports.length > 1 ? imports.length : undefined);
    }
    const binding = imports[0];
    const rejected = importFailure(site, provider, meta.text, binding);
    if (rejected !== undefined)
        return rejected;
    if (binding.kind === "from-symbol")
        return resolveSymbol(site, provider, meta.text, binding.symbol);
    if (binding.kind === "external" && fromImport)
        return external(site, provider, meta.text);
    return failed(site, provider, meta.text, "unresolved");
};
const resolveBare = (site, provider, file, meta, scopes, entitiesByFile, index, importEntries) => {
    const name = meta.chain[0];
    if (name === undefined)
        return failed(site, provider, meta.text, "unresolved");
    const match = lookupBinding(scopes, meta.scopeId, name);
    if (match === undefined) {
        const module = scopes.get("module");
        if (module !== undefined && moduleStarApplies(module, [], meta.order)) {
            return failed(site, provider, meta.text, "star-import");
        }
        return builtins_1.PYTHON_BUILTINS.has(name)
            ? { ...external(site, provider, name), attrs: { reason: "builtin" } }
            : failed(site, provider, meta.text, "unresolved");
    }
    const choice = chooseBinding(match.scope, match.bindings, false, meta.order);
    if ("reason" in choice)
        return failed(site, provider, meta.text, choice.reason, choice.detail, choice.candidateCount);
    if (choice.binding.kind === "import") {
        return resolveBareImport(site, provider, meta, match.scope.id, name, index, importEntries);
    }
    const candidates = declarationAt(entitiesByFile, file, choice.binding);
    if (candidates.length !== 1) {
        return failed(site, provider, meta.text, candidates.length > 1 ? "ambiguous" : "unresolved", candidates.length > 1 ? "multiple declaration entities match the binding" : undefined, candidates.length > 1 ? candidates.length : undefined);
    }
    return resolveEntity(site, provider, file, name, candidates[0]);
};
const resolveAttributeImport = (site, provider, meta, bindings, index, receiver) => {
    for (const binding of bindings) {
        const rejected = importFailure(site, provider, meta.text, binding);
        if (rejected !== undefined)
            return rejected;
    }
    const modules = bindings.filter((binding) => binding.kind === "module" || binding.kind === "external");
    const targetIdentity = (binding) => {
        const target = binding.kind === "external" ? binding : binding.target;
        if ("file" in target)
            return `module:${target.file}`;
        if ("dir" in target)
            return `namespace:${target.dir}`;
        if ("specifier" in target)
            return `external:${target.specifier}`;
        return `${target.kind}:${target.detail}${"candidateCount" in target ? `:${target.candidateCount}` : ""}`;
    };
    const matches = modules.filter(({ prefixSegments }) => prefixSegments.length <= receiver.length &&
        prefixSegments.every((part, offset) => receiver[offset] === part));
    if (matches.length === 0)
        return failed(site, provider, meta.text, "dispatch", "method dispatch cannot be statically resolved");
    const longest = matches.reduce((length, binding) => Math.max(length, binding.prefixSegments.length), 0);
    const best = new Map(matches.filter((binding) => binding.prefixSegments.length === longest)
        .map((binding) => [targetIdentity(binding), binding]));
    if (best.size > 1)
        return failed(site, provider, meta.text, "ambiguous", "multiple module prefixes match the call", best.size);
    const binding = best.values().next().value;
    if (binding.kind === "external" || binding.target.kind === "external")
        return external(site, provider, meta.text);
    if (binding.target.kind === "namespace") {
        return failed(site, provider, meta.text, "dispatch", "method dispatch cannot be statically resolved");
    }
    if (binding.target.kind === "ambiguous" || binding.target.kind === "unresolved") {
        return failed(site, provider, meta.text, binding.target.kind, binding.target.detail, binding.target.kind === "ambiguous" ? binding.target.candidateCount : undefined);
    }
    if (receiver.length !== longest) {
        return failed(site, provider, meta.text, "dispatch", "method dispatch cannot be statically resolved");
    }
    const member = meta.chain[meta.chain.length - 1];
    return member === undefined
        ? failed(site, provider, meta.text, "dispatch", "method dispatch cannot be statically resolved")
        : resolveSymbol(site, provider, meta.text, index.resolveModuleMember(binding.target.file, member));
};
const resolveAttribute = (site, provider, meta, scopes, index) => {
    const name = meta.chain[0];
    if (name === "self" || name === "cls") {
        return failed(site, provider, meta.text, "dispatch", "method call on self/cls requires class hierarchy");
    }
    if (name === undefined)
        return failed(site, provider, meta.text, "dispatch", "method dispatch cannot be statically resolved");
    const match = lookupBinding(scopes, meta.scopeId, name);
    if (match === undefined) {
        const module = scopes.get("module");
        return module !== undefined && moduleStarApplies(module, [], meta.order)
            ? failed(site, provider, meta.text, "star-import")
            : failed(site, provider, meta.text, "dispatch", "method dispatch cannot be statically resolved");
    }
    if (match.bindings.some((binding) => binding.kind !== "import")) {
        return failed(site, provider, meta.text, "dispatch", "method call on value cannot be statically resolved");
    }
    const choice = chooseBinding(match.scope, match.bindings, true, meta.order);
    if ("reason" in choice) {
        if (choice.reason === "dynamic" || choice.reason === "unresolved") {
            return failed(site, provider, meta.text, "dispatch", "method call on value cannot be statically resolved");
        }
        return failed(site, provider, meta.text, choice.reason, choice.detail, choice.candidateCount);
    }
    if (choice.binding.kind !== "import") {
        return failed(site, provider, meta.text, "dispatch", "method call on value cannot be statically resolved");
    }
    if (index === undefined)
        return failed(site, provider, meta.text, "unresolved");
    return resolveAttributeImport(site, provider, meta, boundImports(index, match.scope.id, name), index, meta.chain.slice(0, -1));
};
const resolvePythonCalls = ({ extractedByFile, resolvedImports, entitiesByFile, siteEntitiesByFile, provider, }) => {
    const relations = [];
    for (const [file, sites] of siteEntitiesByFile) {
        const extracted = extractedByFile.get(file);
        const metadata = new Map((extracted?.calls ?? []).map((call) => [call.siteKey, call]));
        const scopes = new Map((extracted?.scopes ?? []).map((scope) => [scope.id, scope]));
        const imports = resolvedImports.get(file);
        for (const site of sites) {
            if (site.kind !== "site" || site.subkind !== "call")
                continue;
            const siteKey = (0, types_1.pySpanKey)(site.location.line, site.location.column, site.location.endLine ?? site.location.line, site.location.endColumn ?? site.location.column);
            const meta = metadata.get(siteKey);
            if (meta === undefined) {
                relations.push(failed(site, provider, site.text ?? site.name ?? "", "unresolved"));
            }
            else if (meta.calleeKind === "dynamic") {
                relations.push(failed(site, provider, meta.text, "dynamic", "dynamic call expression cannot be statically resolved"));
            }
            else if (meta.calleeKind === "attribute") {
                relations.push(resolveAttribute(site, provider, meta, scopes, imports));
            }
            else {
                relations.push(resolveBare(site, provider, file, meta, scopes, entitiesByFile, imports, extracted?.imports ?? []));
            }
        }
    }
    return relations;
};
exports.resolvePythonCalls = resolvePythonCalls;
