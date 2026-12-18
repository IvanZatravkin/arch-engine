"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.buildRustCargoFacts = exports.hasCargoParser = void 0;
/** Purpose: Read Cargo workspace and dependency facts from the captured snapshot. */
const toml_1 = require("../core/toml");
const cargo_lints_1 = require("./cargo-lints");
const cargo_manifest_1 = require("./cargo-manifest");
const cargo_workspaces_1 = require("./cargo-workspaces");
const KINDS = {
    dependencies: "normal", "dev-dependencies": "dev", dev_dependencies: "dev",
    "build-dependencies": "build", build_dependencies: "build",
};
const hasCargoParser = () => (0, toml_1.loadTomlParser)() !== undefined;
exports.hasCargoParser = hasCargoParser;
const prepareCrates = (groups, presentFiles, limits) => {
    const candidates = [];
    const lints = [];
    for (const group of groups) {
        const workspaceLints = (0, cargo_lints_1.collectWorkspaceLints)(group.root, limits);
        lints.push(...workspaceLints.lints);
        for (const manifest of group.members) {
            const name = (0, cargo_manifest_1.table)(manifest.doc.package) ? manifest.doc.package.name : undefined;
            if (typeof name !== "string") {
                limits.push({ file: manifest.file, kind: "not-collected", detail: "member manifest has no [package].name" });
                continue;
            }
            candidates.push({ manifest, packageName: name, workspaceRoot: group.root, workspaceLints });
        }
    }
    const nameCounts = new Map();
    for (const { packageName } of candidates)
        nameCounts.set(packageName, (nameCounts.get(packageName) ?? 0) + 1);
    const crates = candidates.map(({ manifest, packageName, workspaceRoot, workspaceLints }) => {
        const directory = (0, cargo_manifest_1.dirOf)(manifest.file);
        const id = nameCounts.get(packageName) > 1 ? `${packageName}@${directory || "."}` : packageName;
        const lib = (0, cargo_manifest_1.table)(manifest.doc.lib) ? manifest.doc.lib : undefined;
        const libRoot = manifest.doc.lib === false ? undefined
            : typeof lib?.path === "string" ? (0, cargo_manifest_1.join)(directory, lib.path) : (0, cargo_manifest_1.join)(directory, "src/lib.rs");
        const depIdents = new Map();
        const { targetRoots, targets } = (0, cargo_manifest_1.crateTargets)(manifest, directory, packageName, libRoot, presentFiles);
        const crateLints = (0, cargo_lints_1.collectCrateLints)(manifest, id, workspaceLints, limits);
        lints.push(...crateLints.lints);
        return {
            crate: {
                depIdents, directory, external: 0, hasLints: crateLints.hasLints, id, packageName,
                ...(libRoot === undefined ? {} : { libRoot }),
                line: manifest.lineOf(["package", "name"]) ?? 1, lintsInherited: crateLints.lintsInherited,
                manifest: manifest.file, ...(workspaceRoot === undefined ? {} : { workspaceManifest: workspaceRoot.file }),
                targetRoots, targets,
            },
            depIdents, manifest, packageName, workspaceLints, workspaceRoot,
        };
    });
    return { crates, lints };
};
const resolveDependencies = (crates, manifests, manifestPaths, limits) => {
    const dependencies = [];
    const externalDependencies = [];
    const crateByDirectory = new Map(crates.map(({ crate }) => [crate.directory, crate]));
    for (const prepared of crates) {
        const { crate, depIdents, manifest } = prepared;
        const workspace = (0, cargo_manifest_1.table)(prepared.workspaceRoot?.doc.workspace) ? prepared.workspaceRoot.doc.workspace : {};
        const inherited = (0, cargo_manifest_1.table)(workspace.dependencies) ? workspace.dependencies : {};
        const features = (0, cargo_manifest_1.table)(manifest.doc.features) ? manifest.doc.features : {};
        const dependencyTables = [];
        for (const [key, kind] of Object.entries(KINDS)) {
            if ((0, cargo_manifest_1.table)(manifest.doc[key]))
                dependencyTables.push({ path: [key], kind, deps: manifest.doc[key] });
        }
        for (const [platform, target] of Object.entries((0, cargo_manifest_1.table)(manifest.doc.target) ? manifest.doc.target : {})) {
            if (!(0, cargo_manifest_1.table)(target))
                continue;
            for (const [key, kind] of Object.entries(KINDS)) {
                if ((0, cargo_manifest_1.table)(target[key]))
                    dependencyTables.push({ path: ["target", platform, key], kind, platform, deps: target[key] });
            }
        }
        for (const entry of dependencyTables)
            for (const [alias, raw] of Object.entries(entry.deps)) {
                const spec = (0, cargo_manifest_1.table)(raw) ? raw : {};
                const source = spec.workspace === true && (0, cargo_manifest_1.table)(inherited[alias]) ? inherited[alias] : spec;
                const line = manifest.lineOf([...entry.path, alias]) ?? 1;
                const ident = alias.replace(/-/gu, "_");
                if (spec.workspace === true && inherited[alias] === undefined) {
                    limits.push({ file: manifest.file, line, kind: "not-collected", detail: `${alias} inherits from [workspace.dependencies], which has no such entry` });
                    continue;
                }
                const dependencyName = String(spec.package ?? source.package ?? alias);
                const enabledBy = Object.entries(features).filter(([, values]) => Array.isArray(values) && values.some((value) => value === alias || value === `dep:${alias}` || String(value).startsWith(`${alias}/`))).map(([feature]) => feature);
                const pathValue = typeof spec.path === "string" ? spec.path : spec.workspace === true && typeof source.path === "string" ? source.path : undefined;
                const base = spec.path === pathValue ? crate.directory : prepared.workspaceRoot ? (0, cargo_manifest_1.dirOf)(prepared.workspaceRoot.file) : crate.directory;
                const target = pathValue === undefined ? undefined : crateByDirectory.get((0, cargo_manifest_1.join)(base, pathValue));
                if (target === undefined) {
                    const targetManifest = pathValue === undefined ? undefined : (0, cargo_manifest_1.join)((0, cargo_manifest_1.join)(base, pathValue), "Cargo.toml");
                    if (targetManifest !== undefined && manifestPaths.has(targetManifest) && !manifests.has(targetManifest)) {
                        limits.push({ file: manifest.file, line, kind: "not-collected", detail: `${alias} path dependency manifest ${targetManifest} is present but was not collected` });
                    }
                    else {
                        depIdents.set(ident, null);
                        crate.external += 1;
                        externalDependencies.push({
                            alias: ident, file: manifest.file, from: crate.id, fromManifest: manifest.file, kind: entry.kind, line,
                            ...(spec.optional === true ? { optional: { features: enabledBy } } : {}), packageName: dependencyName,
                            ...(entry.platform === undefined ? {} : { platform: entry.platform }),
                        });
                    }
                    continue;
                }
                if (dependencyName !== target.packageName) {
                    limits.push({ file: manifest.file, line, kind: "not-collected", detail: `${alias} path dependency names ${dependencyName}, but resolves to ${target.id}` });
                    continue;
                }
                depIdents.set(ident, target.id);
                dependencies.push({ from: crate.id, to: target.id, kind: entry.kind, ...(entry.platform === undefined ? {} : { platform: entry.platform }),
                    ...(spec.optional === true ? { optional: { features: enabledBy } } : {}), file: manifest.file, line,
                    fromManifest: manifest.file, toManifest: target.manifest, alias: ident });
            }
    }
    return { dependencies, externalDependencies };
};
/** Missing parser is reported separately so Rust source facts can still be collected. */
const buildRustCargoFacts = (files) => {
    const parser = (0, toml_1.loadTomlParser)();
    if (parser === undefined)
        return undefined;
    const limits = [];
    const allFiles = files.listFiles();
    const presentFiles = new Set(allFiles);
    const isCargoToml = (file) => file === "Cargo.toml" || file.endsWith("/Cargo.toml");
    const paths = allFiles.filter(isCargoToml);
    const manifestPaths = new Set(paths);
    const manifests = new Map();
    const uncapturedManifests = new Set();
    for (const file of paths) {
        const text = files.text(file);
        if (text !== undefined) {
            const manifest = (0, cargo_manifest_1.parseManifest)(parser, file, text, limits);
            if (manifest !== undefined)
                manifests.set(file, manifest);
        }
        else {
            uncapturedManifests.add(file);
            limits.push({ file, kind: "not-collected", detail: "Cargo manifest text was not captured in the snapshot" });
        }
    }
    for (const limit of files.provenance.limits) {
        if (limit.kind !== "directory" && isCargoToml(limit.path) && !uncapturedManifests.has(limit.path)) {
            uncapturedManifests.add(limit.path);
            manifestPaths.add(limit.path);
            limits.push({ file: limit.path, kind: "not-collected", detail: `Cargo manifest was not captured (${limit.reason})` });
        }
    }
    const workspaceRoots = [...manifests.values()].filter(({ doc }) => (0, cargo_manifest_1.table)(doc.workspace));
    const groups = (0, cargo_workspaces_1.discoverCargoCrateGroups)(workspaceRoots, manifests, manifestPaths, limits);
    const prepared = prepareCrates(groups, presentFiles, limits);
    const resolved = resolveDependencies(prepared.crates, manifests, manifestPaths, limits);
    return {
        crates: prepared.crates.map(({ crate }) => crate),
        dependencies: resolved.dependencies,
        externalDependencies: resolved.externalDependencies,
        lints: prepared.lints,
        limits,
    };
};
exports.buildRustCargoFacts = buildRustCargoFacts;
