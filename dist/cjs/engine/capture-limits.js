"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.repositoryInventoryLimits = exports.isRelevantUncaptured = exports.captureLimitsForStep = exports.filesStepMatcher = exports.filesStepFilter = exports.providerCouldMatchGlob = exports.couldContainMatchingSource = void 0;
/** Purpose: Relate snapshot inventory gaps to the source paths a query could have read. */
const node_path_1 = __importDefault(require("node:path"));
const source_globs_1 = require("../core/source-globs");
const languages_1 = require("../languages");
const GENERIC_SOURCE_EXTENSIONS = (0, languages_1.allSourceExtensions)();
const extensionsFor = (store, provider) => {
    const configured = [...new Set((store.sourceGlobs.get(provider) ?? []).flatMap((glob) => [...glob.matchAll(/\.([a-z\d]+)/giu)].flatMap((match) => match[1] === undefined ? [] : [match[1]])))];
    return configured.length > 0 ? configured : GENERIC_SOURCE_EXTENSIONS;
};
const globsFor = (store, provider) => store.sourceGlobs.get(provider) ?? extensionsFor(store, provider).map((extension) => `**/*.${extension}`);
const probePath = (directory, extension) => node_path_1.default.posix.join(directory, `__uncaptured__.${extension}`);
const couldContainMatchingSource = (store, directory, provider, matches, queryGlob) => {
    const globs = globsFor(store, provider);
    const exclusions = store.excludedDirectories.get(provider) ?? [];
    const queryGlobs = queryGlob === undefined ? [] : Array.isArray(queryGlob) ? queryGlob : [queryGlob];
    return extensionsFor(store, provider).some((extension) => {
        const candidates = [probePath(directory, extension), probePath(node_path_1.default.posix.join(directory, "__uncaptured__"), extension)];
        for (const entry of queryGlobs) {
            const exact = !/[?*{]/u.test(entry);
            const queryCandidate = exact ? entry : entry.replace(/[?*]/gu, "x").replace(/\{([^,}]+)(?:,[^}]+)*\}/gu, "$1");
            if (queryCandidate === directory || queryCandidate.startsWith(`${directory}/`))
                candidates.push(queryCandidate);
        }
        return candidates.some((file) => globs.some((glob) => (0, source_globs_1.globRegex)(glob).test(file)) &&
            !(0, source_globs_1.isExcludedDirectory)(node_path_1.default.posix.dirname(file), exclusions) && matches(file));
    });
};
exports.couldContainMatchingSource = couldContainMatchingSource;
const providerCouldMatchGlob = (store, provider, glob) => {
    const providerGlobs = globsFor(store, provider);
    const query = (0, source_globs_1.globRegex)(glob);
    const providerPatterns = providerGlobs.map(source_globs_1.globRegex);
    const exclusions = store.excludedDirectories.get(provider) ?? [];
    const wildcard = glob.search(/[?*{]/u);
    const literal = wildcard < 0 ? "" : glob.slice(0, wildcard);
    const directory = wildcard < 0 ? undefined : literal.endsWith("/")
        ? literal.replace(/\/+$/u, "")
        : node_path_1.default.posix.dirname(literal || ".");
    const namePrefix = wildcard < 0 || literal.endsWith("/") ? "" : node_path_1.default.posix.basename(literal);
    return extensionsFor(store, provider).some((extension) => {
        const candidates = directory === undefined ? [glob] : [
            node_path_1.default.posix.join(directory, `${namePrefix}__uncaptured__.${extension}`),
            node_path_1.default.posix.join(directory, "__uncaptured__", `${namePrefix}source.${extension}`),
        ];
        return candidates.some((file) => query.test(file) && providerPatterns.some((pattern) => pattern.test(file)) &&
            !(0, source_globs_1.isExcludedDirectory)(node_path_1.default.posix.dirname(file), exclusions));
    });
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
