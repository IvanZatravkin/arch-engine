"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.workspaceLookup = void 0;
/** Purpose: Retry failed native package lookups with the unique captured member's build layout. */
const node_path_1 = __importDefault(require("node:path"));
const sync_1 = require("typescript7/sync");
const ts7_config_1 = require("./ts7-config");
const ts7_resolution_targets_1 = require("./ts7-resolution-targets");
const workspace_membership_1 = require("./workspace-membership");
const within = (root, target) => {
    const relative = node_path_1.default.relative(root, target);
    return !node_path_1.default.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${node_path_1.default.sep}`);
};
const entryCandidates = (directory, pkg, subpath) => {
    if (subpath)
        return [`.${subpath}`];
    const { types, typings, module, main } = pkg.manifest;
    const { rootDir, outDir, declarationDir } = pkg.options;
    const candidates = new Set();
    for (const entry of [types, typings, module, main]) {
        if (typeof entry !== "string" || !entry.length)
            continue;
        const target = node_path_1.default.resolve(directory, entry);
        if (!within(directory, target))
            continue;
        const build = [outDir, declarationDir].find((dir) => dir !== undefined && within(dir, target));
        if (build !== undefined && rootDir !== undefined) {
            const source = node_path_1.default.resolve(rootDir, node_path_1.default.relative(build, target));
            if (within(directory, source))
                candidates.add(`./${node_path_1.default.relative(directory, source)}`);
        }
        candidates.add(`./${node_path_1.default.relative(directory, target)}`);
    }
    candidates.add("./index");
    return [...candidates];
};
const privateScope = (bytes, importer) => {
    for (let current = importer;; current = node_path_1.default.dirname(current)) {
        if (bytes.has(node_path_1.default.join(current, "package.json")))
            return current;
        if (node_path_1.default.dirname(current) === current)
            return undefined;
    }
};
const resolveMember = (pkg, snapshot, directory, name, mode) => {
    const resolve = (specifier) => pkg.resolver.resolveModuleName(specifier, directory, mode, { snapshot }).resolvedModule;
    const hit = resolve(name);
    if (hit !== undefined || name.startsWith("#") || Object.hasOwn(pkg.manifest, "exports"))
        return hit;
    const subpath = name.slice((0, ts7_resolution_targets_1.packageNameOf)(name).length);
    for (const entry of entryCandidates(directory, pkg, subpath)) {
        if (!within(directory, node_path_1.default.resolve(directory, entry)))
            continue;
        const result = resolve(entry);
        if (result !== undefined)
            return result;
    }
    return undefined;
};
const workspaceLookup = (api, snapshot, files, bytes, options, createResolver) => {
    const membership = (0, workspace_membership_1.workspaceMembership)(files);
    const members = new Set(membership.members.values());
    const packages = new Map();
    for (const [file, text] of bytes) {
        if (node_path_1.default.basename(file) !== "package.json")
            continue;
        const directory = node_path_1.default.dirname(file);
        const manifest = (0, ts7_resolution_targets_1.manifestAt)(text);
        if (manifest === undefined || (manifest.imports === undefined && !members.has(files.relative(directory))))
            continue;
        const local = (0, ts7_config_1.memberOptions)(api, bytes, directory, options);
        if (local !== undefined)
            packages.set(directory, { manifest, options: local, resolver: createResolver(local) });
    }
    return (name, importer, mode) => {
        if (/^[./]/u.test(name) || name.includes("?"))
            return undefined;
        const packageName = (0, ts7_resolution_targets_1.packageNameOf)(name);
        const ambiguous = membership.ambiguous.get(packageName);
        if (ambiguous !== undefined)
            return { target: {
                    state: "local-missing", candidates: [...ambiguous].sort(), reason: `ambiguous workspace package ${packageName}`,
                } };
        const member = membership.members.get(packageName);
        const root = name.startsWith("#") ? privateScope(bytes, importer) : member === undefined ? undefined : files.absolute(member);
        if (root === undefined)
            return undefined;
        const pkg = packages.get(root);
        const directory = name.startsWith("#") ? importer : root;
        if (pkg !== undefined) {
            const resolve = (as) => resolveMember(pkg, snapshot, directory, name, as);
            if (!mode) {
                const esm = resolve(sync_1.ModuleKind.ESNext);
                const cjs = resolve(sync_1.ModuleKind.CommonJS);
                if (esm?.resolvedFileName !== cjs?.resolvedFileName) {
                    const candidates = [esm, cjs].flatMap((hit) => hit ? [files.relative(hit.resolvedFileName) ?? hit.resolvedFileName] : []);
                    return { target: { state: "local-missing", candidates, reason: `conflicting workspace modes for ${name}` } };
                }
            }
            const resolved = resolve(mode);
            if (resolved !== undefined)
                return { resolved };
        }
        return { target: {
                state: "local-missing", candidates: [files.relative(root)],
                reason: `captured package does not resolve ${name} in the requested mode`,
            } };
    };
};
exports.workspaceLookup = workspaceLookup;
