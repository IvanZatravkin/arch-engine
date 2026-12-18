"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.recordUseSite = exports.recordUseLimit = exports.recordResolvedImport = exports.resolveModulePrefix = exports.resolveImportedOrigin = exports.createUseResolutionContext = exports.crateIdent = exports.BUILTIN_CRATES = void 0;
/** Purpose: Shared ModNode prefix walker, imported-origin lookup, and site/limit helpers for Rust use resolution. */
const querying_1 = require("../querying");
exports.BUILTIN_CRATES = new Set(["std", "core", "alloc", "proc_macro", "test"]);
const crateIdent = (id) => id.replace(/-/gu, "_");
exports.crateIdent = crateIdent;
const scopedImport = (mod, name, scopeKey) => {
    for (let scope = scopeKey; scope !== undefined;) {
        const imported = mod.scopedImportedSymbols.get(scope)?.get(name);
        if (imported !== undefined)
            return imported;
        const parent = /^(.*):\d+:\d+$/u.exec(scope);
        scope = parent?.[1];
    }
    return mod.importedSymbols.get(name);
};
const createUseResolutionContext = (modNodes, dependencies, crates, throwOnRootSuper) => {
    const crateByManifest = new Map(crates.map((crate) => [crate.manifest, crate]));
    const libRootByManifest = new Map();
    for (const crate of crates) {
        const roots = [...modNodes.values()].filter(({ crateManifest, parent }) => crateManifest === crate.manifest && parent === undefined);
        const libNode = roots.find(({ filePath }) => (crate.libRoot !== undefined && filePath === crate.libRoot) ||
            filePath === "src/lib.rs" || filePath.endsWith("/src/lib.rs") ||
            (crate.libRoot === undefined && crate.targetRoots[0] === filePath));
        if (libNode !== undefined)
            libRootByManifest.set(crate.manifest, libNode);
    }
    const rootMacros = new Map();
    for (const mod of modNodes.values()) {
        if (mod.exportedMacros.size === 0)
            continue;
        const target = rootMacros.get(mod.rootId) ?? new Set();
        for (const macroName of mod.exportedMacros)
            target.add(macroName);
        rootMacros.set(mod.rootId, target);
    }
    return { crateByManifest, crates, dependencies, libRootByManifest, modNodes, rootMacros, throwOnRootSuper };
};
exports.createUseResolutionContext = createUseResolutionContext;
const resolveImportedOrigin = (modNodes, startMod, startName) => {
    let cur = startMod;
    let name = startName;
    const seen = new Set();
    while (true) {
        const key = `${cur.id}\0${name}`;
        if (seen.has(key))
            return undefined;
        seen.add(key);
        if (cur.localDecls.has(name))
            return { itemName: name, origin: cur };
        const imp = cur.importedSymbols.get(name);
        if (!imp || imp.isModule)
            return undefined;
        const next = modNodes.get(imp.targetId);
        if (!next)
            return undefined;
        if (imp.unverified)
            return { itemName: imp.itemName ?? name, origin: next, unverified: true };
        cur = next;
        name = imp.itemName ?? name;
    }
};
exports.resolveImportedOrigin = resolveImportedOrigin;
const isAncestor = (ancestor, mod) => {
    for (let current = mod; current !== undefined; current = current.parent) {
        if (current === ancestor)
            return true;
    }
    return false;
};
const resolveModulePrefix = (ctx, mod, segs, scopeKey) => {
    const leadingRoot = segs[0] === "::";
    const clean = leadingRoot ? segs.slice(1) : segs;
    const first = clean[0];
    if (!first)
        return { kind: "outcome", outcome: { kind: "unresolved" } };
    const crate = mod.crateManifest ? ctx.crateByManifest.get(mod.crateManifest) : undefined;
    let cur;
    let idx = 1;
    if (!leadingRoot && first === "crate")
        cur = ctx.modNodes.get(mod.rootId);
    else if (!leadingRoot && first === "self")
        cur = mod;
    else if (!leadingRoot && first === "super") {
        cur = mod.parent;
        while (idx < clean.length && clean[idx] === "super") {
            cur = cur?.parent;
            idx += 1;
        }
        if (!cur) {
            if (ctx.throwOnRootSuper)
                throw (0, querying_1.diagnosticError)(`\`${segs.join("::")}\` in ${mod.filePath} climbs above its crate root.`, "`super` names the parent module, and a crate root has none.", "Remove a `super` segment or use a `crate::` path.");
            return { kind: "outcome", outcome: { kind: "unresolved" } };
        }
    }
    else if (!leadingRoot && mod.children.has(first))
        cur = mod.children.get(first);
    else if (!leadingRoot && mod.unmodelledChildren.has(first)) {
        return { kind: "outcome", outcome: { kind: "unresolved", reason: mod.unmodelledChildren.get(first) } };
    }
    else if (crate !== undefined && first === (0, exports.crateIdent)(crate.name ?? crate.id) && ctx.libRootByManifest.has(crate.manifest)) {
        cur = ctx.libRootByManifest.get(crate.manifest);
    }
    else if (mod.crateManifest !== undefined && ctx.dependencies.some(({ fromManifest, alias }) => fromManifest === mod.crateManifest && alias === first)) {
        const dep = ctx.dependencies.find(({ fromManifest, alias }) => fromManifest === mod.crateManifest && alias === first);
        cur = ctx.libRootByManifest.get(dep.toManifest) ?? [...ctx.modNodes.values()].find(({ crateManifest, parent }) => crateManifest === dep.toManifest && parent === undefined);
        if (!cur)
            return { kind: "outcome", outcome: { kind: "unresolved" } };
    }
    else if (crate?.depIdents?.get(first) === null || exports.BUILTIN_CRATES.has(first)) {
        return { kind: "outcome", outcome: { kind: "external" } };
    }
    else if (!leadingRoot && scopedImport(mod, first, scopeKey) !== undefined) {
        const imp = scopedImport(mod, first, scopeKey);
        if (!imp.isModule) {
            const target = ctx.modNodes.get(imp.targetId);
            if (!target)
                return { kind: "outcome", outcome: { kind: "unresolved" } };
            return { kind: "imported-item", name: imp.itemName ?? first, rem: clean, target, ...(imp.unverified ? { unverified: true } : {}) };
        }
        cur = ctx.modNodes.get(imp.targetId);
    }
    else if (!leadingRoot && mod.localDecls.has(first))
        return { current: mod, kind: "module", rem: clean };
    else if (ctx.crates.length === 0 && !leadingRoot)
        return { kind: "outcome", outcome: { kind: "external" } };
    else
        return { kind: "outcome", outcome: { kind: "unresolved" } };
    if (!cur)
        return { kind: "outcome", outcome: { kind: "unresolved" } };
    let current = cur;
    while (idx < clean.length) {
        const segment = clean[idx];
        if (segment === "self" || segment === "*") {
            idx += 1;
            continue;
        }
        let nextChild = current.children.get(segment) ?? current.reexportedModules.get(segment);
        if (nextChild === undefined) {
            if (current.unmodelledChildren.has(segment)) {
                return { kind: "outcome", outcome: { kind: "unresolved", reason: current.unmodelledChildren.get(segment) } };
            }
            const imported = current.importedSymbols.get(segment);
            if (!imported?.isModule)
                break;
            if (isAncestor(current, mod))
                nextChild = ctx.modNodes.get(imported.targetId);
            if (nextChild === undefined)
                return { kind: "outcome", outcome: { kind: "unresolved" } };
        }
        current = nextChild;
        idx += 1;
    }
    return { current, kind: "module", rem: clean.slice(idx) };
};
exports.resolveModulePrefix = resolveModulePrefix;
const recordResolvedImport = (mod, localName, pub, moduleScope, scopeKey, res) => {
    if (res.kind === "external") {
        if (!pub || mod.reexportedExternalItems.has(localName))
            return false;
        mod.reexportedExternalItems.add(localName);
        return true;
    }
    let changed = false;
    const isModule = res.kind === "local" && res.isModuleTarget;
    const imports = moduleScope ? mod.importedSymbols : (mod.scopedImportedSymbols.get(scopeKey) ?? new Map());
    const next = {
        isModule, itemName: res.kind === "local" ? (res.itemName ?? localName) : res.name,
        targetId: res.target.id, ...(res.kind === "unverified" ? { unverified: true } : {}),
    };
    const prev = imports.get(localName);
    // Keep the first resolved binding so #[cfg]-alternate duplicate `use` items do not oscillate across fixpoint passes.
    if (prev === undefined || (prev.unverified && !next.unverified)) {
        imports.set(localName, next);
        changed = true;
    }
    if (!moduleScope)
        mod.scopedImportedSymbols.set(scopeKey, imports);
    if (pub && isModule && moduleScope && !mod.reexportedModules.has(localName)) {
        mod.reexportedModules.set(localName, res.target);
        changed = true;
    }
    return changed;
};
exports.recordResolvedImport = recordResolvedImport;
const recordUseLimit = (sink, file, line, detail) => {
    const key = `${file}\0${line}\0${detail}`;
    if (sink.seenLimits.has(key))
        return;
    sink.seenLimits.add(key);
    sink.limits.push({ detail, file, line });
};
exports.recordUseLimit = recordUseLimit;
const recordUseSite = (sink, site) => {
    const key = `${site.filePath}\0${site.line}\0${site.column}\0${site.endLine}\0${site.endColumn}`;
    const existing = sink.useSites.get(key);
    if (existing === undefined) {
        sink.useSites.set(key, site);
        return;
    }
    const merged = existing.resolution === "unresolved" && site.resolution !== "unresolved" ? site : existing;
    sink.useSites.set(key, { ...merged, inCfgTest: existing.inCfgTest && site.inCfgTest });
};
exports.recordUseSite = recordUseSite;
