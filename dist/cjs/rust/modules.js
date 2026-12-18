"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.loadRustModules = exports.useEdges = exports.resolveRustUses = void 0;
/** Purpose: Build the Rust module tree from `mod` declarations and resolve `use` paths to module files. */
const node_path_1 = __importDefault(require("node:path"));
const querying_1 = require("../querying");
const cargo_manifest_1 = require("./cargo-manifest");
const module_paths_1 = require("./module-paths");
const syntax_1 = require("./syntax");
var uses_1 = require("./uses");
Object.defineProperty(exports, "resolveRustUses", { enumerable: true, get: function () { return uses_1.resolveRustUses; } });
Object.defineProperty(exports, "useEdges", { enumerable: true, get: function () { return uses_1.useEdges; } });
/**
 * Cargo's crate-root convention: `src/lib.rs`, `src/main.rs`, the files directly in `src/bin` and each
 * `src/bin/<name>/main.rs`, plus the files directly in a package-level `tests`, `benches` or `examples` directory.
 * A `tests` directory under `src/` is an ordinary module directory.
 */
const crateRootFile = /(?:^|\/)src\/(?:lib\.rs|main\.rs|bin\/[^/]+\.rs|bin\/[^/]+\/main\.rs)$|^(?!.*(?:^|\/)src\/)(?:.*\/)?(?:tests|benches|examples)\/[^/]+\.rs$/u;
const pathAttribute = /^#\[\s*path\s*=\s*"([^"]*)"\s*\]$/u;
const isCargoManifest = (file) => file === "Cargo.toml" || file.endsWith("/Cargo.toml");
const ancestorCargoManifest = (filePath, manifests) => {
    for (let directory = node_path_1.default.posix.dirname(filePath); directory !== "."; directory = node_path_1.default.posix.dirname(directory)) {
        const manifest = `${directory}/Cargo.toml`;
        if (manifests.has(manifest))
            return manifest;
    }
    return manifests.has("Cargo.toml") ? "Cargo.toml" : undefined;
};
const hasRootCfgTest = (node) => node.namedChildren.some((child) => child.type === "inner_attribute_item" && (0, syntax_1.isPositiveCfgTest)(child.text));
const declaredModules = (parent, inline, parentCfgTest = false) => {
    const containerCfgTest = parentCfgTest || hasRootCfgTest(parent);
    return (0, syntax_1.itemsOf)(parent).flatMap(({ attributes, node }) => {
        if (node.type !== "mod_item")
            return [];
        const name = node.childForFieldName("name")?.text ?? "";
        const body = node.childForFieldName("body");
        const modCfgTest = containerCfgTest || attributes.some(syntax_1.isPositiveCfgTest);
        const pathAttr = attributes.map((text) => pathAttribute.exec(text)?.[1]).find((value) => value !== undefined);
        if (body !== null)
            return declaredModules(body, [...inline, { name, path: pathAttr }], modCfgTest);
        return [{ ...(0, syntax_1.positionOf)(node), inCfgTest: modCfgTest, inline, name, path: pathAttr }];
    });
};
const crateForRoot = (crates, crateRoot) => crates.filter(({ directory, libRoot, targetRoots, targets }) => libRoot === crateRoot ||
    targetRoots.includes(crateRoot) ||
    (targets?.some(({ path: targetPath }) => targetPath === crateRoot) ?? false) ||
    crateRoot.startsWith(directory ? `${directory}/` : ""))
    .sort((left, right) => right.directory.length - left.directory.length)[0];
const crateRootKindOf = (filePath, crate) => {
    const targetKind = crate?.targets?.find(({ path: targetPath }) => targetPath === filePath)?.kind;
    if (targetKind !== undefined)
        return targetKind;
    if (crate?.libRoot === filePath)
        return "lib";
    const rel = crate !== undefined && crate.directory !== "" && filePath.startsWith(`${crate.directory}/`)
        ? filePath.slice(crate.directory.length + 1)
        : filePath;
    if (rel === "src/lib.rs" || rel.endsWith("/src/lib.rs"))
        return "lib";
    if (/(?:^|\/)src\/(?:main\.rs|bin\/)/u.test(rel))
        return "bin";
    if (!/(?:^|\/)src\//u.test(rel)) {
        if (rel.startsWith("tests/") || /\/tests\//u.test(rel))
            return "test";
        if (rel.startsWith("benches/") || /\/benches\//u.test(rel))
            return "bench";
        if (rel.startsWith("examples/") || /\/examples\//u.test(rel))
            return "example";
    }
    return undefined;
};
const refinedKindOf = (baseKind, allReachableViaCfgTest, reachingRootKinds) => {
    if (baseKind !== "production")
        return baseKind;
    if (allReachableViaCfgTest || (reachingRootKinds.length > 0 && reachingRootKinds.every((k) => k === "test" || k === "bench")))
        return "test";
    if (reachingRootKinds.length > 0 && reachingRootKinds.every((k) => k === "example"))
        return "example";
    return "production";
};
/**
 * Loads the module tree of every crate root in the source population, as one list in path order (the order TypeScript
 * facts use). `#[path = "…"]` on a top-level `mod x;` is followed relative to the declaring file's directory, and a
 * module declared twice in one crate, as `#[cfg]` alternatives do, is loaded once. Without `reportLimit`, an unresolved
 * `mod x;` or a population file no crate root reaches throws; with it, the affected file is reported and collection continues.
 */
const loadRustModules = (context, parser, crates = [], reportLimit) => {
    const population = new Map(context.sourceModules.map((input) => [input.filePath, input]));
    const trees = new Map();
    const modules = new Map();
    const modEdges = new Map();
    const load = (input, parent, crateRoot) => {
        const { filePath } = input;
        const key = `${crateRoot}\n${filePath}`;
        const loaded = modules.get(key);
        if (loaded !== undefined)
            return loaded;
        let tree;
        try {
            tree = trees.get(filePath) ?? (0, syntax_1.parseRust)(parser, context, filePath);
        }
        catch (error) {
            if (reportLimit === undefined)
                throw error;
            reportLimit(filePath, error instanceof Error ? error.message : String(error), undefined, "module");
            return undefined;
        }
        trees.set(filePath, tree);
        const crate = crateForRoot(crates, crateRoot);
        const crateManifest = crate?.manifest;
        const isCrateRoot = parent === undefined;
        const crateRootKind = isCrateRoot ? crateRootKindOf(filePath, crate) : undefined;
        const inlineChildren = [];
        const submoduleTargets = {};
        const module = {
            ...input, ...(crateManifest === undefined ? {} : { crateManifest }),
            ...(crateRootKind === undefined ? {} : { crateRootKind }),
            allReachableViaCfgTest: true, children: new Map(), inlineChildren, isCrateRoot, parent,
            rootId: crateRoot, submoduleTargets, tree, unmodelledChildren: new Map(),
        };
        modules.set(key, module);
        const edgesForMod = [];
        modEdges.set(key, edgesForMod);
        const directory = parent === undefined || node_path_1.default.posix.basename(filePath) === "mod.rs"
            ? node_path_1.default.posix.dirname(filePath)
            : filePath.slice(0, -".rs".length);
        for (const declared of declaredModules(module.tree, [])) {
            const inlineNames = declared.inline.map(({ name }) => name);
            const base = declared.inline.reduce((dir, seg, idx) => node_path_1.default.posix.join(idx === 0 && seg.path !== undefined ? node_path_1.default.posix.dirname(filePath) : dir, seg.path ?? seg.name), directory);
            const pathBase = declared.inline.length === 0 ? node_path_1.default.posix.dirname(filePath) : base;
            const candidates = declared.path === undefined
                ? [node_path_1.default.posix.join(base, `${declared.name}.rs`), node_path_1.default.posix.join(base, declared.name, "mod.rs")]
                : [node_path_1.default.posix.join(pathBase, declared.path)];
            const child = candidates.map((candidate) => population.get(candidate)).find((found) => found !== undefined);
            if (child === undefined) {
                const error = (0, querying_1.diagnosticError)(`\`mod ${declared.name};\` in ${filePath} resolves to none of ${candidates.join(", ")} in the source population.`, "Every module declaration must resolve to a source file, or its uses and tests would be missing from the facts.", "Add the file, widen the selected source globs to include it, or remove the declaration.");
                if (reportLimit === undefined)
                    throw error;
                reportLimit(filePath, error.message, candidates[0], "module");
                if (inlineNames.length === 0)
                    module.unmodelledChildren.set(declared.name, error.message);
                continue;
            }
            const loadedChild = load(child, module, crateRoot);
            if (loadedChild !== undefined) {
                submoduleTargets[`${declared.line}:${declared.column}`] = loadedChild.filePath;
                edgesForMod.push({ inCfgTest: declared.inCfgTest, suffix: [...inlineNames, declared.name].join("::"), toKey: `${crateRoot}\n${loadedChild.filePath}` });
                if (inlineNames.length === 0)
                    module.children.set(declared.name, loadedChild);
                else
                    inlineChildren.push({ child: loadedChild, inline: inlineNames, name: declared.name });
            }
        }
        return module;
    };
    for (const input of context.sourceModules) {
        const owned = crates.length === 0 || crateForRoot(crates, input.filePath) !== undefined;
        const explicit = crates.some(({ libRoot, targetRoots, targets }) => libRoot === input.filePath || targetRoots.includes(input.filePath) || (targets?.some(({ path: targetPath }) => targetPath === input.filePath) ?? false));
        if (owned && (crateRootFile.test(input.filePath) || explicit))
            load(input, undefined, input.filePath);
    }
    const missingRoots = new Set(crates.flatMap(({ targetRoots, targets }) => [
        ...targetRoots,
        ...(targets ?? []).filter(({ kind, path: file }) => kind !== "lib" || context.files.fileExists(node_path_1.default.resolve(context.rootDirectory, file))).map(({ path: file }) => file),
    ]).filter((file) => !population.has(file)));
    for (const file of missingRoots)
        reportLimit?.(file, `Rust target root ${file} is outside the selected source population.`, file, "module-path");
    const visited = new Set();
    const reachingRootKindsByFile = new Map();
    const queue = [];
    for (const [key, mod] of modules) {
        if (!mod.isCrateRoot || hasRootCfgTest(mod.tree))
            continue;
        visited.add(key);
        reachingRootKindsByFile.set(mod.filePath, [...(reachingRootKindsByFile.get(mod.filePath) ?? []), mod.crateRootKind]);
        queue.push(key);
    }
    for (let head = 0; head < queue.length; head += 1) {
        const curKey = queue[head];
        for (const edge of modEdges.get(curKey) ?? []) {
            if (edge.inCfgTest || visited.has(edge.toKey))
                continue;
            const target = modules.get(edge.toKey);
            if (target === undefined || hasRootCfgTest(target.tree))
                continue;
            visited.add(edge.toKey);
            const rootKind = modules.get(`${target.rootId}\n${target.rootId}`)?.crateRootKind;
            reachingRootKindsByFile.set(target.filePath, [...(reachingRootKindsByFile.get(target.filePath) ?? []), rootKind]);
            queue.push(edge.toKey);
        }
    }
    const nonCfgReachedFiles = new Set([...visited].map((key) => modules.get(key).filePath));
    for (const [key, mod] of modules) {
        const mutable = mod;
        mutable.allReachableViaCfgTest = !visited.has(key);
        mutable.kind = refinedKindOf(mod.kind, !nonCfgReachedFiles.has(mod.filePath), reachingRootKindsByFile.get(mod.filePath) ?? []);
    }
    const pathEdges = [...modEdges].flatMap(([from, edges]) => edges.map(({ suffix, toKey }) => ({ from, suffix, to: toKey })));
    const pathResult = (0, module_paths_1.resolveModulePaths)([...modules].map(([key, module]) => ({
        isCrateRoot: module.isCrateRoot, key, recovered: module.tree.hasError,
    })), pathEdges);
    const byFilePaths = new Map();
    const byFileUncertainty = new Map();
    for (const [key, module] of modules) {
        const path = pathResult.paths.get(key);
        if (path !== undefined)
            byFilePaths.set(module.filePath, new Set([...(byFilePaths.get(module.filePath) ?? []), path]));
        const reason = pathResult.uncertain.get(key);
        if (reason !== undefined)
            byFileUncertainty.set(module.filePath, new Set([...(byFileUncertainty.get(module.filePath) ?? []), reason]));
    }
    const finalized = [...modules.values()].map((module) => {
        const paths = byFilePaths.get(module.filePath) ?? new Set();
        const reasons = byFileUncertainty.get(module.filePath);
        if (paths.size === 1 && reasons === undefined)
            return { ...module, modulePath: [...paths][0] };
        if (paths.size > 1) {
            const detail = `Rust module ${module.filePath} has conflicting authored paths: ${[...paths].sort().join(", ")}.`;
            reportLimit?.(module.filePath, detail, undefined, "module-path");
            return module;
        }
        if (reasons !== undefined) {
            reportLimit?.(module.filePath, `Rust module path for ${module.filePath} is incomplete: ${[...reasons].join("; ")}.`, undefined, "module-path");
        }
        return module;
    });
    const claimed = new Set(finalized.map(({ filePath }) => filePath));
    const orphans = context.sourceModules.filter(({ filePath }) => !claimed.has(filePath));
    const cargoManifests = new Set([
        ...context.files.listFiles(),
        ...context.files.provenance.limits.filter(({ kind }) => kind !== "directory").map(({ path: file }) => file),
    ].filter(isCargoManifest));
    if (orphans.length > 0) {
        for (const { filePath } of orphans) {
            const manifest = ancestorCargoManifest(filePath, cargoManifests);
            const unreadableManifest = manifest !== undefined && !(0, cargo_manifest_1.isReadableManifest)(context.files, manifest) ? `; ${manifest} would own it but could not be read` : "";
            const error = (0, querying_1.diagnosticError)(`Rust source ${filePath} is not reachable from any crate root.`, "Without a `mod` path from lib.rs, main.rs or a tests/bin/bench/example file, its `crate::` and `super::` paths cannot be resolved.", "Declare the module with `mod` from a reachable module, or exclude it from capture.");
            if (reportLimit === undefined)
                throw error;
            reportLimit(filePath, error.message, undefined, "module");
            reportLimit(filePath, `Rust module path for ${filePath} is unknown because no captured crate root reaches it${unreadableManifest}.`, undefined, "module-path");
        }
    }
    return finalized.sort((left, right) => left.filePath.localeCompare(right.filePath));
};
exports.loadRustModules = loadRustModules;
