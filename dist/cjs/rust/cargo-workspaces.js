"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.discoverCargoCrateGroups = void 0;
/** Purpose: Group captured package manifests by Cargo workspace ownership. */
const source_globs_1 = require("../core/source-globs");
const cargo_manifest_1 = require("./cargo-manifest");
const hasPackage = (manifest) => (0, cargo_manifest_1.table)(manifest.doc.package);
/** Workspace membership is local to each root; unclaimed package manifests are standalone crates. */
const discoverCargoCrateGroups = (workspaceRoots, manifests, manifestPaths, limits) => {
    const roots = [...workspaceRoots].sort((left, right) => left.file.localeCompare(right.file));
    const workspaceDirectories = new Set(roots.map(({ file }) => (0, cargo_manifest_1.dirOf)(file)));
    const claimed = new Set();
    const excluded = new Set();
    const groups = [];
    for (const root of roots) {
        const workspace = (0, cargo_manifest_1.table)(root.doc.workspace) ? root.doc.workspace : {};
        const patterns = Array.isArray(workspace.members) ? workspace.members.map(String) : [];
        const excludes = Array.isArray(workspace.exclude)
            ? workspace.exclude.map((entry) => (0, source_globs_1.globRegex)((0, cargo_manifest_1.join)((0, cargo_manifest_1.dirOf)(root.file), String(entry))))
            : [];
        const excludedFromRoot = new Set([...manifestPaths].filter((file) => {
            const directory = (0, cargo_manifest_1.dirOf)(file);
            return excludes.some((exclude) => exclude.test(directory) || exclude.test(`${directory}/entry`));
        }));
        for (const file of excludedFromRoot)
            excluded.add(file);
        const memberFiles = new Set();
        if (hasPackage(root)) {
            memberFiles.add(root.file);
            claimed.add(root.file);
        }
        for (const pattern of patterns) {
            const memberDir = (0, cargo_manifest_1.join)((0, cargo_manifest_1.dirOf)(root.file), pattern);
            const matcher = (0, source_globs_1.globRegex)(memberDir ? `${memberDir}/Cargo.toml` : "Cargo.toml");
            const hits = [...manifestPaths].filter((file) => {
                if (file !== root.file && workspaceDirectories.has((0, cargo_manifest_1.dirOf)(file)))
                    return false;
                return matcher.test(file) && !excludedFromRoot.has(file);
            });
            if (hits.length === 0) {
                limits.push({ file: root.file, line: root.lineOf(["workspace", "members"]), kind: "not-collected", detail: `member "${pattern}" matches no captured Cargo.toml` });
            }
            for (const file of hits) {
                if (claimed.has(file))
                    continue;
                claimed.add(file);
                memberFiles.add(file);
            }
        }
        groups.push({ root, members: [...memberFiles].flatMap((file) => {
                const manifest = manifests.get(file);
                return manifest === undefined ? [] : [manifest];
            }) });
    }
    for (const manifest of manifests.values()) {
        if (hasPackage(manifest) && !claimed.has(manifest.file) && !excluded.has(manifest.file)) {
            groups.push({ root: undefined, members: [manifest] });
        }
    }
    return groups;
};
exports.discoverCargoCrateGroups = discoverCargoCrateGroups;
