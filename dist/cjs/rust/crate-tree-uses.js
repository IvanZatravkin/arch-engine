"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.collectRustUses = void 0;
const use_resolution_1 = require("./use-resolution");
const checkEnumSuffix = (origin, enumName, exportedName, rest, target) => {
    const variants = origin.enumVariants.get(enumName);
    return variants && rest.length === 2 && (rest[1] === "*" || variants.has(rest[1]))
        ? { isModuleTarget: false, itemName: exportedName, kind: "local", target }
        : { kind: "unresolved", reason: variants ? `${rest.slice(1).join("::")} is not a variant of enum ${enumName}` : `${rest.join("::")} is not a known module or enum` };
};
const checkItemSuffix = (modNodes, ctx, current, raw) => {
    const rest = raw.length >= 2 && raw.at(-1) === "self" ? raw.slice(0, -1) : raw;
    if (rest.length === 0)
        return { isModuleTarget: true, kind: "local", target: current };
    const symbol = rest[0];
    if (current.localDecls.has(symbol))
        return rest.length === 1
            ? { isModuleTarget: false, itemName: symbol, kind: "local", target: current }
            : checkEnumSuffix(current, symbol, symbol, rest, current);
    if (current.parent === undefined && ctx.rootMacros.get(current.id)?.has(symbol))
        return rest.length === 1
            ? { isModuleTarget: false, itemName: symbol, kind: "local", target: current } : { kind: "unresolved" };
    if (current.importedSymbols.has(symbol)) {
        if (rest.length === 1)
            return { isModuleTarget: false, itemName: symbol, kind: "local", target: current };
        const resolved = (0, use_resolution_1.resolveImportedOrigin)(modNodes, current, symbol);
        if (resolved?.unverified)
            return { kind: "unverified", moduleId: resolved.origin.id, name: resolved.itemName, target: current };
        return resolved ? checkEnumSuffix(resolved.origin, resolved.itemName, symbol, rest, current) : { kind: "unresolved" };
    }
    if (current.reexportedExternalItems.has(symbol))
        return { isModuleTarget: false, itemName: symbol, kind: "local", target: current };
    if (current.hasGlobReexport || current.hasItemMacro)
        return { kind: "unverified", moduleId: current.id, name: symbol, target: current };
    return { kind: "unresolved", reason: `${symbol} is not a known module or item` };
};
const resolveSegments = (modNodes, ctx, mod, segments, scope) => {
    const prefix = (0, use_resolution_1.resolveModulePrefix)(ctx, mod, segments, scope);
    if (prefix.kind === "outcome")
        return prefix.outcome;
    if (prefix.kind === "imported-item") {
        if (prefix.unverified && prefix.rem.length === 1)
            return { kind: "unverified", moduleId: prefix.target.id, name: prefix.name, target: prefix.target };
        return checkItemSuffix(modNodes, ctx, prefix.target, [prefix.name, ...prefix.rem.slice(1)]);
    }
    return checkItemSuffix(modNodes, ctx, prefix.current, prefix.rem);
};
const collectRustUses = (modNodes, moduleIds, useCfg, crates, dependencies) => {
    const ctx = (0, use_resolution_1.createUseResolutionContext)(modNodes, dependencies, crates, false);
    const limits = [];
    const seenLimits = new Set();
    const addLimit = (limit) => {
        const key = JSON.stringify(limit);
        if (!seenLimits.has(key)) {
            seenLimits.add(key);
            limits.push(limit);
        }
    };
    const crateFor = (mod) => mod.crateManifest === undefined ? undefined : ctx.crateByManifest.get(mod.crateManifest)?.id;
    const maxPasses = Math.max(modNodes.size + 2, 16);
    for (let pass = 0; pass < maxPasses; pass += 1) {
        let changed = false;
        for (const mod of modNodes.values())
            for (const use of mod.rawUses) {
                if (use.unparsed)
                    continue;
                const result = resolveSegments(modNodes, ctx, mod, use.segments, use.scopeKey);
                if (result.kind === "unresolved")
                    continue;
                const local = use.alias ?? use.segments.at(-1);
                if (!local || local === "*" || local === "self" || local === "super")
                    continue;
                if ((0, use_resolution_1.recordResolvedImport)(mod, local, use.pub, true, use.scopeKey, result))
                    changed = true;
            }
        if (!changed)
            break;
    }
    // A dependency crate with no captured root has no module to resolve into, only the crate itself.
    const sourcelessDependency = (mod, segments) => {
        const rooted = segments[0] === "::";
        const first = segments[rooted ? 1 : 0];
        if (first === undefined || (!rooted && mod.children.has(first)))
            return undefined;
        const dep = ctx.dependencies.find(({ fromManifest, alias }) => fromManifest === mod.crateManifest && alias === first);
        if (dep === undefined || [...modNodes.values()].some(({ crateManifest, parent }) => crateManifest === dep.toManifest && parent === undefined))
            return undefined;
        return ctx.crateByManifest.get(dep.toManifest)?.id;
    };
    const uses = [];
    const seenUses = new Set();
    const unverified = new Map();
    for (const mod of modNodes.values())
        for (const use of mod.rawUses) {
            const from = moduleIds.get(mod.id);
            const fromCrate = crateFor(mod);
            if (from === undefined || fromCrate === undefined)
                continue;
            if (use.unparsed) {
                addLimit({ file: mod.filePath, line: use.declarationLine, kind: "use-unresolved", detail: `cannot parse use declaration "${use.rawPath}" in ${mod.filePath}` });
                continue;
            }
            const result = resolveSegments(modNodes, ctx, mod, use.segments, use.scopeKey);
            if (result.kind === "external")
                continue;
            let to;
            let toCrate;
            if (result.kind !== "unresolved") {
                if (result.kind === "unverified")
                    unverified.set(result.moduleId, (unverified.get(result.moduleId) ?? new Set()).add(result.name));
                to = moduleIds.get(result.target.id);
                toCrate = crateFor(result.target);
            }
            else if (result.reason === undefined)
                to = toCrate = sourcelessDependency(mod, use.segments);
            if (to === undefined || toCrate === undefined) {
                addLimit({ file: mod.filePath, line: use.declarationLine, kind: "use-unresolved", detail: result.kind === "unresolved"
                        ? `cannot resolve use path "${use.rawPath}" from ${from}${result.reason ? ` (${result.reason})` : ""}`
                        : `resolved use target for "${use.rawPath}" is outside the collected module tree` });
                continue;
            }
            const key = `${from}\0${to}\0${use.rawPath}`;
            if (seenUses.has(key))
                continue;
            seenUses.add(key);
            const cfg = useCfg.get(`${from}\0${use.declarationLine}\0${use.declarationColumn}`);
            uses.push({ from, fromCrate, to, toCrate, path: use.rawPath,
                ...(use.pub ? { pub: true } : {}), ...(cfg === undefined ? {} : { cfg }),
                anchor: { file: mod.filePath, line: use.line } });
        }
    for (const [nodeId, names] of unverified) {
        const node = modNodes.get(nodeId);
        if (node === undefined)
            continue;
        const id = moduleIds.get(nodeId) ?? nodeId;
        const why = node.hasItemMacro && node.hasGlobReexport ? "item-making macro and glob re-export"
            : node.hasItemMacro ? "item-making macro" : "glob re-export";
        addLimit({ file: node.filePath, kind: "use-unverified", detail: `${id}: ${names.size} ${names.size === 1 ? "name" : "names"} not checked: ${why} (${[...names].sort().join(", ")})` });
    }
    return { uses, limits };
};
exports.collectRustUses = collectRustUses;
