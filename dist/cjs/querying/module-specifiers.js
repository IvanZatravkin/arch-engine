"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.resolutionFailure = exports.declaredPackageNames = exports.dependencyNames = exports.packageNameOf = exports.isBareSpecifier = void 0;
const isBareSpecifier = (specifier) => !specifier.startsWith(".") && !specifier.startsWith("/");
exports.isBareSpecifier = isBareSpecifier;
const packageNameOf = (specifier) => {
    const segments = specifier.split(/[/?#]/u);
    return specifier.startsWith("@") ? segments.slice(0, 2).join("/") : segments[0] ?? "";
};
exports.packageNameOf = packageNameOf;
const dependencySections = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
const dependencyNames = (manifest) => new Set(dependencySections.flatMap((section) => {
    const entries = manifest?.[section];
    return entries !== null && typeof entries === "object" && !Array.isArray(entries)
        ? Object.keys(entries)
        : [];
}));
exports.dependencyNames = dependencyNames;
/**
 * Read dependency names from the snapshot root's package.json.
 * Includes dependencies, dev/peer/optional dependencies; an absent manifest yields
 * an empty set. JSON errors propagate; results are not cached.
 */
const declaredPackageNames = (files) => {
    const text = files.readFile(files.absolute("package.json"));
    if (text === undefined)
        return new Set();
    const parsed = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
        return new Set();
    return (0, exports.dependencyNames)(parsed);
};
exports.declaredPackageNames = declaredPackageNames;
const resolutionFailure = (consumer, specifier) => {
    throw new Error(`WHAT: ${consumer} has an unresolved ${specifier === undefined ? "non-literal dynamic import" : `internal import '${specifier}'`}.\n` +
        "WHY: The observed module target must be statically resolvable before consumer relations can be collected; otherwise dependency traversal and cardinality are incomplete.\n" +
        `HOW: ${specifier === undefined
            ? "Remove the dynamic dependency or rehome loading with its owner if it is unnecessary or wrongly owned; if it remains intentional, make the target statically resolvable with literal imports or an explicit registry of literal module loaders."
            : "Remove the import or rehome its responsibility if the dependency is unnecessary or wrongly owned; if it remains intentional, make the specifier resolvable by correcting the specifier, compiler path mapping, or target file."}`);
};
exports.resolutionFailure = resolutionFailure;
