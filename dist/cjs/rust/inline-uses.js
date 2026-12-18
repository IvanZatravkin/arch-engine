"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.collectInlineUses = void 0;
const syntax_1 = require("./syntax");
const use_resolution_1 = require("./use-resolution");
const use_tree_1 = require("./use-tree");
const SKIP_NODES = new Set(["use_declaration", "attribute_item", "inner_attribute_item", "token_tree"]);
const PATH_NODES = new Set(["scoped_identifier", "scoped_type_identifier", "generic_type", "generic_type_with_turbofish"]);
const LEAF_PATH_NODES = new Set(["identifier", "type_identifier", "crate", "self", "super"]);
const extractInlinePath = (node) => {
    if (LEAF_PATH_NODES.has(node.type))
        return { segments: [node.text], typeArgNodes: [] };
    if (node.type === "generic_type" || node.type === "generic_type_with_turbofish") {
        const typeNode = node.childForFieldName("type");
        if (typeNode === null)
            return undefined;
        const base = extractInlinePath(typeNode);
        if (base === undefined)
            return undefined;
        const argsNode = node.childForFieldName("type_arguments");
        return {
            segments: base.segments,
            typeArgNodes: argsNode === null ? base.typeArgNodes : [...base.typeArgNodes, argsNode],
        };
    }
    if (node.type === "scoped_identifier" || node.type === "scoped_type_identifier") {
        const pathNode = node.childForFieldName("path");
        const nameNode = node.childForFieldName("name");
        if (nameNode === null)
            return undefined;
        if (pathNode === null)
            return { segments: ["::", nameNode.text], typeArgNodes: [] };
        const base = extractInlinePath(pathNode);
        if (base === undefined)
            return undefined;
        return { segments: [...base.segments, nameNode.text], typeArgNodes: base.typeArgNodes };
    }
    return undefined;
};
const checkInlineItemSuffix = (ctx, cur, rem) => {
    if (rem.length === 0)
        return { isModuleTarget: true, kind: "local", target: cur };
    const sym = rem[0];
    if (cur.localDecls.has(sym))
        return { isModuleTarget: false, itemName: sym, kind: "local", target: cur };
    if (cur.parent === undefined && ctx.rootMacros.get(cur.id)?.has(sym)) {
        return { isModuleTarget: false, itemName: sym, kind: "local", target: cur };
    }
    if (cur.importedSymbols.has(sym)) {
        if (rem.length === 1) {
            const imp = cur.importedSymbols.get(sym);
            return imp.unverified
                ? { kind: "unverified", moduleId: cur.id, name: sym, target: cur }
                : { isModuleTarget: false, itemName: sym, kind: "local", target: cur };
        }
        const resolved = (0, use_resolution_1.resolveImportedOrigin)(ctx.modNodes, cur, sym);
        if (resolved?.unverified)
            return { kind: "unverified", moduleId: resolved.origin.id, name: resolved.itemName, target: cur };
        return resolved ? { isModuleTarget: false, itemName: sym, kind: "local", target: cur } : { kind: "unresolved" };
    }
    if (cur.reexportedExternalItems.has(sym))
        return { isModuleTarget: false, itemName: sym, kind: "local", target: cur };
    if (cur.hasGlobReexport || cur.hasItemMacro)
        return { kind: "unverified", moduleId: cur.id, name: sym, target: cur };
    return { kind: "unresolved", reason: `${sym} is not a known module or item` };
};
const resolveInlineSegments = (ctx, mod, segs) => {
    const prefix = (0, use_resolution_1.resolveModulePrefix)(ctx, mod, segs);
    if (prefix.kind === "outcome")
        return prefix.outcome;
    if (prefix.kind === "imported-item") {
        return checkInlineItemSuffix(ctx, prefix.target, [prefix.name, ...prefix.rem.slice(1)]);
    }
    return checkInlineItemSuffix(ctx, prefix.current, prefix.rem);
};
const isQualifiedRoot = (segments, mod, crate, workspaceCrateIdents, ctx) => {
    const leadingRoot = segments[0] === "::";
    const clean = leadingRoot ? segments.slice(1) : segments;
    if (clean.length < 2)
        return false;
    const first = clean[0];
    if (!leadingRoot && (first === "crate" || first === "super" || first === "self"))
        return true;
    if (workspaceCrateIdents.has(first))
        return true;
    if (crate?.depIdents?.has(first))
        return true;
    return mod.crateManifest !== undefined &&
        ctx.dependencies.some(({ fromManifest, alias }) => fromManifest === mod.crateManifest && alias === first);
};
const inlineSiteFact = (mod, targetPath, span, inCfgTest, resolution, extra = {}) => ({
    column: span.column,
    declarationColumn: span.column,
    declarationLine: span.line,
    endColumn: span.endColumn,
    endLine: span.endLine,
    filePath: mod.filePath,
    inCfgTest,
    inlinePath: true,
    kind: "import",
    line: span.line,
    rawPath: targetPath,
    resolution,
    specifier: targetPath,
    ...extra,
});
/** Collect inline `crate::`, `super::`, `self::`, and crate-qualified paths across all loaded modules. */
const collectInlineUses = (ctx, rootModules, sink) => {
    const workspaceCrateIdents = new Set(ctx.crates.map(({ id, name }) => (0, use_resolution_1.crateIdent)(name ?? id)));
    const visitModule = (mod, tree) => {
        const crate = mod.crateManifest ? ctx.crateByManifest.get(mod.crateManifest) : undefined;
        const seen = new Set();
        const emitPath = (currentMod, node, segments, localCfgTest) => {
            if (!isQualifiedRoot(segments, currentMod, crate, workspaceCrateIdents, ctx))
                return;
            const targetPath = (0, use_tree_1.formatUsePath)(segments);
            const effectiveCfgTest = localCfgTest || currentMod.allReachableViaCfgTest;
            const span = (0, use_tree_1.spanOfNode)(node);
            const dedupKey = `${targetPath}\0${effectiveCfgTest}\0${span.line}`;
            if (seen.has(dedupKey))
                return;
            seen.add(dedupKey);
            const res = resolveInlineSegments(ctx, currentMod, segments);
            if (res.kind === "external") {
                const crateName = segments[0] === "::" ? segments[1] : segments[0];
                (0, use_resolution_1.recordUseSite)(sink, inlineSiteFact(currentMod, targetPath, span, effectiveCfgTest, "external", crateName === undefined ? {} : { crateName }));
                return;
            }
            if (res.kind === "unresolved") {
                (0, use_resolution_1.recordUseLimit)(sink, currentMod.filePath, span.line, `cannot resolve use path "${targetPath}" from ${currentMod.filePath}${res.reason ? ` (${res.reason})` : ""}`);
                (0, use_resolution_1.recordUseSite)(sink, inlineSiteFact(currentMod, targetPath, span, effectiveCfgTest, "unresolved"));
                return;
            }
            const targetCrate = res.target.crateManifest === undefined ? undefined : ctx.crateByManifest.get(res.target.crateManifest)?.id;
            const targetName = res.kind === "local" ? res.itemName : res.name;
            (0, use_resolution_1.recordUseSite)(sink, inlineSiteFact(currentMod, targetPath, span, effectiveCfgTest, res.kind, {
                ...(targetCrate === undefined ? {} : { crateName: targetCrate }),
                targetFile: res.target.filePath,
                ...(targetName === undefined ? {} : { targetName }),
            }));
            const target = res.target.filePath;
            if (target === currentMod.filePath)
                return;
            const edgeKey = `${currentMod.id}\0${res.target.id}\0${targetPath}\0${span.line}`;
            if (!sink.edges.has(edgeKey)) {
                sink.edges.set(edgeKey, {
                    column: span.column, consumer: currentMod.filePath, kind: "import",
                    line: span.line, specifier: targetPath, target, typeOnly: false,
                });
            }
        };
        const walk = (node, currentMod, localCfgTest) => {
            if (SKIP_NODES.has(node.type))
                return;
            if (PATH_NODES.has(node.type)) {
                const extracted = extractInlinePath(node);
                if (extracted !== undefined) {
                    emitPath(currentMod, node, extracted.segments, localCfgTest);
                    for (const typeArgs of extracted.typeArgNodes)
                        walk(typeArgs, currentMod, localCfgTest);
                    return;
                }
            }
            const containerCfgTest = localCfgTest || (0, use_tree_1.hasInnerCfgTest)(node);
            for (const { attributes, node: child } of (0, syntax_1.itemsOf)(node)) {
                const childCfgTest = containerCfgTest || attributes.some(syntax_1.isPositiveCfgTest);
                if (child.type === "mod_item") {
                    const name = child.childForFieldName("name")?.text;
                    const body = child.childForFieldName("body");
                    if (body !== null) {
                        const nextMod = name ? (currentMod.children.get(name) ?? currentMod) : currentMod;
                        walk(body, nextMod, childCfgTest);
                    }
                    continue;
                }
                walk(child, currentMod, childCfgTest);
            }
        };
        walk(tree, mod, false);
    };
    for (const loaded of rootModules) {
        const mod = ctx.modNodes.get(`${loaded.rootId}\0${loaded.filePath}`);
        if (mod !== undefined)
            visitModule(mod, loaded.tree);
    }
};
exports.collectInlineUses = collectInlineUses;
