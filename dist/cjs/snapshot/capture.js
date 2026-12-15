"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.planCapture = exports.captureTier = exports.excludedDirectory = exports.defaultExcluded = exports.defaultCapture = void 0;
const defaultCapture = (filePath) => /\.(?:[cm]?[jt]sx?|jsonc?)$/iu.test(filePath);
exports.defaultCapture = defaultCapture;
const BINARY_EXTENSIONS = /\.(?:png|jpe?g|gif|webp|avif|ico|bmp|tiff?|tga|dds|ktx2?|glb|psd|exr|hdr|woff2?|ttf|otf|eot|zip|gz|tgz|bz2|xz|7z|tar|pdf|wasm|mp[34]|ogg|wav|flac|aac|m4a|webm|mov|avi|mkv|exe|dll|so|dylib|a|lib|o|obj|pdb|class|jar|pyc|pyo|node|bin|dat|sqlite|db|dmg|apk|ipa)$/iu;
/** Binary assets are excluded from text capture regardless of a consumer `capture` filter, so they never consume the text budget. */
const defaultExcluded = (filePath) => BINARY_EXTENSIONS.test(filePath);
exports.defaultExcluded = defaultExcluded;
/** Manifests that load a project or decide a file's module format; selected ones are captured first. */
const manifest = (filePath) => /(?:^|\/)(?:package|tsconfig[^/]*|jsconfig[^/]*)\.json$/u.test(filePath);
/** The `.git` and `node_modules` directories are never captured; the latter is the dependency view's business. */
const excludedDirectory = (filePath) => {
    const segments = filePath.split("/");
    const index = segments.findIndex((segment) => segment === ".git" || segment === "node_modules");
    return index < 0 ? undefined : segments.slice(0, index + 1).join("/");
};
exports.excludedDirectory = excludedDirectory;
/** Evaluate default binary exclusions and the selection union once per candidate before manifest promotion so rejected paths never enter budget tiers. */
const captureTier = (filePath, { capture = exports.defaultCapture, queried = () => false, required = () => false } = {}) => {
    if ((0, exports.defaultExcluded)(filePath))
        return 3;
    if (required(filePath))
        return 0;
    const isCapture = capture(filePath);
    if (!isCapture && !queried(filePath))
        return 3;
    return manifest(filePath) ? 0 : isCapture ? 1 : 2;
};
exports.captureTier = captureTier;
/** Decides, for every file the adapter found, whether its text is read; the rest become inventory entries. Tiers: required, default extras, queried. */
const planCapture = (files, { capture = exports.defaultCapture, maxFileBytes = 8 * 1024 * 1024, maxTotalBytes = 256 * 1024 * 1024, queried = () => false, required = () => false, strict = false }) => {
    const read = new Set();
    const skipped = [];
    const limit = (path, size, reason) => {
        if (strict)
            throw new Error(`Snapshot limit (${reason}): ${path}`);
        skipped.push({ kind: "file", path, reason, size });
    };
    const ranked = files.map((file) => ({ ...file, tier: file.tier ?? (0, exports.captureTier)(file.path, { capture, queried, required }) }));
    for (const { path, size, tier } of ranked)
        if (tier === 3)
            skipped.push({ kind: "file", path, reason: "not-selected", size });
    let total = 0;
    for (const { path, size } of ranked.filter(({ tier }) => tier < 3).sort((left, right) => left.tier - right.tier)) {
        if (size > maxFileBytes)
            limit(path, size, "too-large");
        else if (total + size > maxTotalBytes)
            limit(path, size, "over-budget");
        else {
            total += size;
            read.add(path);
        }
    }
    return { read, skipped };
};
exports.planCapture = planCapture;
