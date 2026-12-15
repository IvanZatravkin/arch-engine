"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.buildRustCargoFacts = exports.hasCargoParser = void 0;
/** Purpose: Read Cargo workspace and dependency facts from the captured snapshot. */
const source_globs_1 = require("../core/source-globs");
const toml_1 = require("../core/toml");
const cargo_lints_1 = require("./cargo-lints");
const cargo_manifest_1 = require("./cargo-manifest");
const KINDS = {
    dependencies: "normal", "dev-dependencies": "dev", dev_dependencies: "dev",
    "build-dependencies": "build", build_dependencies: "build",
};
const hasCargoParser = () => (0, toml_1.loadTomlParser)() !== undefined;
exports.hasCargoParser = hasCargoParser;
const buildGroup = (root, members, manifests, manifestPaths, presentFiles, limits) => {
    const crates = [];
    const dependencies = [];
    const externalDependencies = [];
    const workspaceLints = (0, cargo_lints_1.collectWorkspaceLints)(root, limits);
    const lints = [...workspaceLints.lints];
    const memberByDirectory = new Map();
    for (const manifest of members) {
        const name = (0, cargo_manifest_1.table)(manifest.doc.package) ? manifest.doc.package.name : undefined;
        if (typeof name !== "string") {
            limits.push({ file: manifest.file, kind: "not-collected", detail: "member manifest has no [package].name" });
            continue;
        }
        const directory = (0, cargo_manifest_1.dirOf)(manifest.file);
        const lib = (0, cargo_manifest_1.table)(manifest.doc.lib) ? manifest.doc.lib : undefined;
        const libRoot = manifest.doc.lib === false ? undefined
            : typeof lib?.path === "string" ? (0, cargo_manifest_1.join)(directory, lib.path) : (0, cargo_manifest_1.join)(directory, "src/lib.rs");
        const depIdents = new Map();
        const { targetRoots, targets } = (0, cargo_manifest_1.crateTargets)(manifest, directory, name, libRoot, presentFiles);
        const crateLints = (0, cargo_lints_1.collectCrateLints)(manifest, name, workspaceLints, limits);
        lints.push(...crateLints.lints);
        const crate = {
            depIdents, directory, external: 0, hasLints: crateLints.hasLints, id: name, ...(libRoot === undefined ? {} : { libRoot }),
            line: manifest.lineOf(["package", "name"]) ?? 1, lintsInherited: crateLints.lintsInherited, manifest: manifest.file, targetRoots, targets,
        };
        crates.push(crate);
        memberByDirectory.set(crate.directory, { crate, depIdents });
    }
    const inherited = (0, cargo_manifest_1.table)(root?.doc.workspace) && (0, cargo_manifest_1.table)(root.doc.workspace.dependencies) ? root.doc.workspace.dependencies : {};
    for (const { crate, depIdents } of memberByDirectory.values()) {
        const manifest = manifests.get(crate.manifest);
        const features = (0, cargo_manifest_1.table)(manifest.doc.features) ? manifest.doc.features : {};
        const dependencyTables = [];
        for (const [key, kind] of Object.entries(KINDS))
            if ((0, cargo_manifest_1.table)(manifest.doc[key]))
                dependencyTables.push({ path: [key], kind, deps: manifest.doc[key] });
        for (const [platform, target] of Object.entries((0, cargo_manifest_1.table)(manifest.doc.target) ? manifest.doc.target : {})) {
            if (!(0, cargo_manifest_1.table)(target))
                continue;
            for (const [key, kind] of Object.entries(KINDS))
                if ((0, cargo_manifest_1.table)(target[key]))
                    dependencyTables.push({ path: ["target", platform, key], kind, platform, deps: target[key] });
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
                const packageName = String(spec.package ?? source.package ?? alias);
                const enabledBy = Object.entries(features).filter(([, values]) => Array.isArray(values) && values.some((value) => value === alias || value === `dep:${alias}` || String(value).startsWith(`${alias}/`))).map(([feature]) => feature);
                const pathValue = typeof spec.path === "string" ? spec.path : spec.workspace === true && typeof source.path === "string" ? source.path : undefined;
                const base = pathValue !== undefined && spec.path === pathValue ? crate.directory : root ? (0, cargo_manifest_1.dirOf)(root.file) : crate.directory;
                const target = pathValue === undefined ? undefined : memberByDirectory.get((0, cargo_manifest_1.join)(base, pathValue))?.crate;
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
                            ...(spec.optional === true ? { optional: { features: enabledBy } } : {}), packageName,
                            ...(entry.platform === undefined ? {} : { platform: entry.platform }),
                        });
                    }
                    continue;
                }
                if (packageName !== target.id) {
                    limits.push({ file: manifest.file, line, kind: "not-collected", detail: `${alias} path dependency names ${packageName}, but resolves to ${target.id}` });
                    continue;
                }
                depIdents.set(ident, target.id);
                dependencies.push({ from: crate.id, to: target.id, kind: entry.kind, ...(entry.platform === undefined ? {} : { platform: entry.platform }),
                    ...(spec.optional === true ? { optional: { features: enabledBy } } : {}), file: manifest.file, line,
                    fromManifest: manifest.file, toManifest: target.manifest, alias: ident });
            }
    }
    return { crates, dependencies, externalDependencies, lints };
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
            limits.push({ file: limit.path, kind: "not-collected", detail: `Cargo manifest was not captured (${limit.reason})` });
        }
    }
    const workspaceRoots = [...manifests.values()].filter(({ doc }) => (0, cargo_manifest_1.table)(doc.workspace));
    const workspaceDirectories = new Set(workspaceRoots.map(({ file }) => (0, cargo_manifest_1.dirOf)(file)));
    if (workspaceRoots.length > 0) {
        const built = workspaceRoots.map((root) => {
            const workspace = (0, cargo_manifest_1.table)(root.doc.workspace) ? root.doc.workspace : {};
            const patterns = Array.isArray(workspace.members) ? workspace.members.map(String) : [];
            const excludes = Array.isArray(workspace.exclude) ? workspace.exclude.map((entry) => (0, source_globs_1.globRegex)((0, cargo_manifest_1.join)((0, cargo_manifest_1.dirOf)(root.file), String(entry)))) : [];
            const memberFiles = new Set();
            if ((0, cargo_manifest_1.table)(root.doc.package))
                memberFiles.add(root.file);
            for (const pattern of patterns) {
                const memberDir = (0, cargo_manifest_1.join)((0, cargo_manifest_1.dirOf)(root.file), pattern);
                const matcher = (0, source_globs_1.globRegex)(memberDir ? `${memberDir}/Cargo.toml` : "Cargo.toml");
                const hits = paths.filter((file) => {
                    if (workspaceDirectories.has((0, cargo_manifest_1.dirOf)(file)) && file !== root.file)
                        return false;
                    const directory = (0, cargo_manifest_1.dirOf)(file);
                    return matcher.test(file) && !excludes.some((exclude) => exclude.test(directory) || exclude.test(`${directory}/entry`));
                });
                if (hits.length === 0)
                    limits.push({ file: root.file, line: root.lineOf(["workspace", "members"]), kind: "not-collected", detail: `member "${pattern}" matches no captured Cargo.toml` });
                for (const hit of hits)
                    memberFiles.add(hit);
            }
            return { root, ...buildGroup(root, [...memberFiles].flatMap((file) => manifests.get(file) ?? []), manifests, manifestPaths, presentFiles, limits) };
        });
        const primary = built.sort((left, right) => right.crates.length - left.crates.length ||
            left.root.file.split("/").length - right.root.file.split("/").length || left.root.file.localeCompare(right.root.file))[0];
        return { crates: primary.crates, dependencies: primary.dependencies, externalDependencies: primary.externalDependencies, lints: primary.lints, limits };
    }
    const standalone = [...manifests.values()].filter(({ doc }) => (0, cargo_manifest_1.table)(doc.package));
    const group = buildGroup(undefined, standalone, manifests, manifestPaths, presentFiles, limits);
    return { crates: group.crates, dependencies: group.dependencies, externalDependencies: group.externalDependencies, lints: group.lints, limits };
};
exports.buildRustCargoFacts = buildRustCargoFacts;
