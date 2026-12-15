"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.useEdges = exports.resolveRustUses = void 0;
const inline_uses_1 = require("./inline-uses");
const use_resolution_1 = require("./use-resolution");
const use_tree_1 = require("./use-tree");
const baseUseSite = (mod, u, resolution) => ({
    column: u.column,
    declarationColumn: u.declarationColumn,
    declarationLine: u.declarationLine,
    endColumn: u.endColumn,
    endLine: u.endLine,
    filePath: mod.filePath,
    inCfgTest: u.inCfgTest || mod.allReachableViaCfgTest,
    kind: u.pub ? "re-export" : "import",
    line: u.line,
    rawPath: u.rawPath,
    resolution,
    specifier: u.specifier,
});
/**
 * Resolves `use` edges and per-leaf `use` site facts across modules, inline `mod`s, `pub`/`pub(crate)` re-exports,
 * own-crate root paths, and Cargo path dependencies.
 */
const resolveRustUses = (modules, limits = [], dependencies = [], crates = [], throwOnRootSuper = false, inlineUsePaths = false) => {
    const modNodes = (0, use_tree_1.buildModNodes)(modules);
    const ctx = (0, use_resolution_1.createUseResolutionContext)(modNodes, dependencies, crates, throwOnRootSuper);
    const checkEnumSuffix = (origin, originEnum, exportedSym, rem, target) => {
        const variants = origin.enumVariants.get(originEnum);
        if (variants && rem.length === 2 && (rem[1] === "*" || variants.has(rem[1]))) {
            return { isModuleTarget: false, itemName: exportedSym, kind: "local", target };
        }
        return { kind: "unresolved", reason: variants ? `${rem.slice(1).join("::")} is not a variant of enum ${originEnum}` : `${rem.join("::")} is not a known module or enum` };
    };
    const checkItemSuffix = (cur, rawRem) => {
        const rem = rawRem.length >= 2 && rawRem.at(-1) === "self" ? rawRem.slice(0, -1) : rawRem;
        if (rem.length === 0)
            return { isModuleTarget: true, kind: "local", target: cur };
        const sym = rem[0];
        if (cur.localDecls.has(sym)) {
            return rem.length === 1 ? { isModuleTarget: false, itemName: sym, kind: "local", target: cur } : checkEnumSuffix(cur, sym, sym, rem, cur);
        }
        if (cur.parent === undefined && ctx.rootMacros.get(cur.id)?.has(sym)) {
            return rem.length === 1 ? { isModuleTarget: false, itemName: sym, kind: "local", target: cur } : { kind: "unresolved" };
        }
        if (cur.importedSymbols.has(sym)) {
            if (rem.length === 1)
                return { isModuleTarget: false, itemName: sym, kind: "local", target: cur };
            const resolved = (0, use_resolution_1.resolveImportedOrigin)(modNodes, cur, sym);
            if (resolved?.unverified)
                return { kind: "unverified", moduleId: resolved.origin.id, name: resolved.itemName, target: cur };
            return resolved ? checkEnumSuffix(resolved.origin, resolved.itemName, sym, rem, cur) : { kind: "unresolved" };
        }
        if (cur.reexportedExternalItems.has(sym))
            return { isModuleTarget: false, itemName: sym, kind: "local", target: cur };
        if (cur.hasGlobReexport || cur.hasItemMacro)
            return { kind: "unverified", moduleId: cur.id, name: sym, target: cur };
        return { kind: "unresolved", reason: `${sym} is not a known module or item` };
    };
    const resolveSegments = (mod, segs, scopeKey) => {
        const prefix = (0, use_resolution_1.resolveModulePrefix)(ctx, mod, segs, scopeKey);
        if (prefix.kind === "outcome")
            return prefix.outcome;
        if (prefix.kind === "imported-item") {
            if (prefix.unverified && prefix.rem.length === 1) {
                return { kind: "unverified", moduleId: prefix.target.id, name: prefix.name, target: prefix.target };
            }
            return checkItemSuffix(prefix.target, [prefix.name, ...prefix.rem.slice(1)]);
        }
        return checkItemSuffix(prefix.current, prefix.rem);
    };
    for (let pass = 0; pass < 2; pass += 1) {
        for (const mod of modNodes.values())
            for (const u of mod.rawUses) {
                if (u.unparsed)
                    continue;
                const res = resolveSegments(mod, u.segments, u.scopeKey);
                const leaf = u.segments.at(-1);
                const isModule = res.kind === "local" && res.isModuleTarget;
                const localName = u.alias ?? (leaf === "self" && isModule ? u.segments.at(-2) : leaf);
                if (!localName || localName === "*" || localName === "self" || localName === "super")
                    continue;
                if (res.kind === "external") {
                    if (u.pub)
                        mod.reexportedExternalItems.add(localName);
                    continue;
                }
                if (res.kind !== "local" && res.kind !== "unverified")
                    continue;
                const imports = u.moduleScope ? mod.importedSymbols : (mod.scopedImportedSymbols.get(u.scopeKey) ?? new Map());
                imports.set(localName, {
                    isModule, itemName: res.kind === "local" ? (res.itemName ?? localName) : res.name,
                    targetId: res.target.id, ...(res.kind === "unverified" ? { unverified: true } : {}),
                });
                if (!u.moduleScope)
                    mod.scopedImportedSymbols.set(u.scopeKey, imports);
                if (u.pub && isModule && u.moduleScope)
                    mod.reexportedModules.set(localName, res.target);
            }
    }
    const sink = { edges: new Map(), limits, seenLimits: new Set(), useSites: new Map() };
    const targetsByDecl = new Map();
    for (const mod of modNodes.values())
        for (const u of mod.rawUses) {
            if (u.unparsed) {
                (0, use_resolution_1.recordUseLimit)(sink, mod.filePath, u.declarationLine, `cannot parse use declaration "${u.rawPath}" in ${mod.filePath}`);
                (0, use_resolution_1.recordUseSite)(sink, baseUseSite(mod, u, "unparsed"));
                continue;
            }
            const res = resolveSegments(mod, u.segments, u.scopeKey);
            if (res.kind === "external") {
                const crateName = u.segments[0] === "::" ? u.segments[1] : u.segments[0];
                (0, use_resolution_1.recordUseSite)(sink, { ...baseUseSite(mod, u, "external"), ...(crateName === undefined ? {} : { crateName }) });
                continue;
            }
            if (res.kind === "unresolved") {
                (0, use_resolution_1.recordUseLimit)(sink, mod.filePath, u.declarationLine, `cannot resolve use path "${u.rawPath}" from ${mod.filePath}${res.reason ? ` (${res.reason})` : ""}`);
                (0, use_resolution_1.recordUseSite)(sink, baseUseSite(mod, u, "unresolved"));
                continue;
            }
            const crateName = res.target.crateManifest === undefined ? undefined : ctx.crateByManifest.get(res.target.crateManifest)?.id;
            const targetName = res.kind === "local" ? res.itemName : res.name;
            (0, use_resolution_1.recordUseSite)(sink, {
                ...baseUseSite(mod, u, res.kind),
                ...(crateName === undefined ? {} : { crateName }),
                targetFile: res.target.filePath,
                ...(targetName === undefined ? {} : { targetName }),
            });
            const target = res.target.filePath;
            if (target === mod.filePath)
                continue;
            const seenInDecl = targetsByDecl.get(u.declKey) ?? new Set();
            targetsByDecl.set(u.declKey, seenInDecl);
            if (seenInDecl.has(target))
                continue;
            seenInDecl.add(target);
            const edgeKey = `${mod.id}\0${res.target.id}\0${u.rawPath}`;
            if (!sink.edges.has(edgeKey)) {
                sink.edges.set(edgeKey, {
                    column: u.declarationColumn, consumer: mod.filePath, kind: u.pub ? "re-export" : "import",
                    line: u.declarationLine, specifier: u.specifier, target, typeOnly: false,
                });
            }
        }
    if (inlineUsePaths)
        (0, inline_uses_1.collectInlineUses)(ctx, modules, sink);
    return { edges: [...sink.edges.values()], useSites: [...sink.useSites.values()] };
};
exports.resolveRustUses = resolveRustUses;
const useEdges = (modules, limits = [], dependencies = [], crates = [], throwOnRootSuper = false, inlineUsePaths = false) => (0, exports.resolveRustUses)(modules, limits, dependencies, crates, throwOnRootSuper, inlineUsePaths).edges;
exports.useEdges = useEdges;
