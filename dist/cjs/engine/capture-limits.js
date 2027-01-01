"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.repositoryInventoryLimits = exports.isRelevantUncaptured = exports.captureLimitsForStep = exports.filesStepMatcher = exports.filesStepFilter = exports.providerCouldMatchGlob = exports.couldContainMatchingSource = void 0;
/** Purpose: Relate snapshot inventory gaps to the source paths a query could have read. */
const source_globs_1 = require("../core/source-globs");
const languages_1 = require("../languages");
const GENERIC_SOURCE_EXTENSIONS = (0, languages_1.allSourceExtensions)();
const extensionsFor = (store, provider) => {
    const configured = [...new Set((store.sourceGlobs.get(provider) ?? []).flatMap((glob) => ((0, source_globs_1.expandGlobBraces)(glob) ?? [glob]).flatMap((expanded) => {
            const match = /\.([a-z\d]+)$/iu.exec(expanded);
            return match === null ? [] : [match[1]];
        })))];
    return configured.length > 0 ? configured : GENERIC_SOURCE_EXTENSIONS;
};
const globsFor = (store, provider) => store.sourceGlobs.get(provider) ?? extensionsFor(store, provider).map((extension) => `**/*.${extension}`);
const couldContainMatchingSource = (store, directory, provider, _matches, queryGlob) => {
    const exclusions = store.excludedDirectories.get(provider) ?? [];
    const sourceGlobs = globsFor(store, provider);
    const queryGlobs = queryGlob === undefined ? ["**/*"] : Array.isArray(queryGlob) ? queryGlob : [queryGlob];
    return queryGlobs.some((entry) => sourceGlobs.some((sourceGlob) => (0, source_globs_1.directoryCouldMatchGlob)(directory, exclusions, entry, sourceGlob)));
};
exports.couldContainMatchingSource = couldContainMatchingSource;
const providerCouldMatchGlob = (store, provider, glob) => {
    const providerGlobs = globsFor(store, provider).flatMap((pattern) => (0, source_globs_1.expandGlobBraces)(pattern) ?? [pattern]);
    const exclusions = store.excludedDirectories.get(provider) ?? [];
    return ((0, source_globs_1.expandGlobBraces)(glob) ?? [glob]).some((queryPattern) => providerGlobs.some((providerPattern) => {
        if (!(0, source_globs_1.directoryCouldMatchGlob)((0, source_globs_1.literalDirectoryPrefix)(providerPattern), exclusions, queryPattern))
            return false;
        if (!/[*?{]/u.test(queryPattern))
            return (0, source_globs_1.globRegex)(providerPattern).test(queryPattern);
        const queryExtension = /\.([a-z\d]+)$/iu.exec(queryPattern)?.[1];
        const providerExtension = /\.([a-z\d]+)$/iu.exec(providerPattern)?.[1];
        return queryExtension === undefined || providerExtension === undefined ||
            (0, source_globs_1.globRegex)(`**/*.${providerExtension}`).test(`__probe__.${queryExtension}`);
    }));
};
exports.providerCouldMatchGlob = providerCouldMatchGlob;
const captureLimits = (store, providers, matches, queryGlob) => store.limits.flatMap((limit) => {
    const file = limit.location?.file;
    if (limit.kind !== "uncaptured" || limit.provider !== undefined || limit.targetFile !== undefined ||
        store.familiesOf(limit) !== undefined || file === undefined)
        return [];
    const affected = providers.filter((provider) => {
        if (limit.pathKind === "directory")
            return (0, exports.couldContainMatchingSource)(store, file, provider, matches, queryGlob);
        if (!matches(file))
            return false;
        return store.universe.get(provider)?.includes(file) === true;
    });
    return affected.map((provider) => ({ ...limit, provider }));
});
const filesStepFilter = (step) => {
    const raw = step[1];
    if (typeof raw === "string")
        return { globs: [raw] };
    if (Array.isArray(raw))
        return { globs: raw };
    const arg = (raw ?? {});
    return {
        ...(arg.crate === undefined ? {} : { crate: arg.crate }),
        ...(arg.glob === undefined ? {} : { globs: [arg.glob] }),
        ...(arg.kind === undefined ? {} : { kind: arg.kind }),
    };
};
exports.filesStepFilter = filesStepFilter;
/** Matches snapshot paths belonging to a `files(...)` step's glob and crate filters (ignoring `kind`). */
const filesStepMatcher = (store, step) => {
    const filter = (0, exports.filesStepFilter)(step);
    const patterns = filter.globs?.map(source_globs_1.globRegex);
    const packages = filter.crate === undefined ? undefined : store.ofKind("package").filter(({ subkind }) => subkind === "crate");
    const crateOf = (file) => packages?.filter(({ attrs }) => {
        const dir = typeof attrs?.directory === "string" ? attrs.directory : "";
        return dir === "" || file.startsWith(`${dir}/`);
    }).sort((left, right) => String(right.attrs?.directory ?? "").length - String(left.attrs?.directory ?? "").length)[0]?.name;
    return (file) => (patterns === undefined || patterns.some((pattern) => pattern.test(file))) &&
        (filter.crate === undefined || crateOf(file) === filter.crate ||
            ((file === "Cargo.toml" || file.endsWith("/Cargo.toml")) &&
                (file === "Cargo.toml" || file.split("/").at(-2) === filter.crate || file.split("/").at(-2) === filter.crate.replace(/_/gu, "-"))));
};
exports.filesStepMatcher = filesStepMatcher;
/** Capture gaps that could change the answer to this step. */
const captureLimitsForStep = (store, step, index, providers, families) => {
    if (index === 0 && step[0] === "files") {
        return captureLimits(store, providers, (0, exports.filesStepMatcher)(store, step), (0, exports.filesStepFilter)(step).globs);
    }
    if ((index === 0 && families.length > 0 && step[0] !== "extensions") || step[0] === "importedBy" || step[0] === "sources") {
        return captureLimits(store, providers, () => true);
    }
    return [];
};
exports.captureLimitsForStep = captureLimitsForStep;
/** Capture and repository inventory gaps relevant to the evaluated scope. */
const isRelevantUncaptured = (store, limit, touched, scope) => {
    if (store.familiesOf(limit) !== undefined || limit.kind !== "uncaptured" || limit.targetFile !== undefined || limit.provider === undefined)
        return false;
    return touched.has(limit.provider) && (limit.location === undefined || scope.has(limit.location.file));
};
exports.isRelevantUncaptured = isRelevantUncaptured;
const repositoryInventoryLimits = (store, step) => {
    if (step[0] !== "repositoryFiles")
        return [];
    if (!store.hasRepositoryFiles)
        return [{ detail: "this run has no file listing, so repository files are unknown", kind: "not-collected", provider: "repository" }];
    const pattern = step[1] === undefined ? undefined : (0, source_globs_1.globRegex)(step[1]);
    return store.limits.filter((limit) => limit.kind === "uncaptured" && limit.pathKind === "symlink" &&
        limit.location !== undefined && (pattern === undefined || pattern.test(limit.location.file)));
};
exports.repositoryInventoryLimits = repositoryInventoryLimits;
