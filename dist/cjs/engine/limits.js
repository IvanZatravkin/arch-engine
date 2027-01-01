"use strict";
/** Purpose: Compute provider eligibility and query limits for each evaluation step and the final scope. */
Object.defineProperty(exports, "__esModule", { value: true });
exports.collectLimits = exports.stepLimits = exports.eligibleFor = exports.familyProviders = void 0;
const source_globs_1 = require("../core/source-globs");
const languages_1 = require("../languages");
const capture_limits_1 = require("./capture-limits");
const call_limits_1 = require("./call-limits");
const steps_1 = require("./steps");
/** The fact family a step needs, when one provider could lack it. */
const TARGET_FAMILIES = ["relation:calls", "relation:constructs", "relation:jsx", "relation:references", "relation:type-references"];
const RUST_MODULE_ATTRS = new Set([
    "isCrateRoot", "crateRootKind", "allReachableViaCfgTest", "declaresModules", "passThrough", "impureBarrelLine",
]);
const RUST_ARCHITECTURE_ATTRS = new Set([
    "visibility", "hasDoc", "docHidden", "typeContext", "writtenType", "isTypeParameter", "lineCount", "prodLineCount",
    "prodCodeLineCount", "hasUseAfterItem", "firstUseAfterItemLine", "memberKind", "variantKind", "discriminant", "itemKind",
    "typeText", "hasInitializer", "initializerKind", "initializerType", "fieldName", "index", "valuePath", "attributeKind",
    "lintName", "inner", "reason", "callKind", "inLoop", "enclosingFunction", "unsafeKind", "functionName", "inline", "targetFile",
]);
const RUST_CARGO_ATTRS = new Set(["hasLints", "lintsInherited", "externalDependencies", "crate"]);
const RUST_OPT_IN_ATTRS = new Map([
    ["inlinePath", "rust:use-inline-paths"],
    ["rawProdLineCount", "rust:architecture:raw-line-count"],
]);
const needsRustModulePath = (arg) => arg?.modulePathPrefix !== undefined || arg?.attrs?.modulePath !== undefined;
const familyOf = (step, input = [], eligible) => {
    switch (step[0]) {
        case "files": return [(0, capture_limits_1.filesStepFilter)(step).crate !== undefined ? "crates" : "module"];
        case "packages": return [step[1]?.kind === undefined ? "package" : `package:${step[1].kind}`];
        case "declarations": return ["declaration", ...(step[1]?.exported === undefined ? [] : ["declaration:exported"])];
        case "extensions": return step[1]?.kind === "git-history-by-file" || step[1]?.kind === "cpu-profile-by-function"
            ? [step[1].kind] : [step[1]?.kind === undefined ? "extension" : `extension:${step[1].kind}`];
        case "members": return ["member"];
        case "sites": {
            const site = step[1]?.kind === undefined ? "site" : `site:${step[1].kind}`;
            if (step[1]?.target === undefined)
                return [site];
            const relations = {
                call: "relation:calls", construct: "relation:constructs", jsx: "relation:jsx", reference: "relation:references",
                "type-reference": "relation:type-references",
            };
            return [site, ...(step[1]?.kind === "import" || step[1]?.kind === "use" ? ["imports"] :
                    relations[step[1]?.kind ?? ""] === undefined ? TARGET_FAMILIES : [relations[step[1]?.kind ?? ""]])];
        }
        case "targets": return input.length > 0 && input.every(({ kind, subkind }) => kind === "site" && (subkind === "import" || subkind === "use"))
            ? ["imports"] : step[1]?.kind === undefined ? [...TARGET_FAMILIES, "imports"] :
            step[1].kind === "imports" || step[1].kind === "re-exports" ? ["imports"] : [`relation:${step[1].kind}`];
        case "sources": return input.length > 0 && input.every(({ kind, attrs }) => kind === "package" && attrs?.external === true)
            ? ["imports"] : step[1]?.kind === undefined ? [...TARGET_FAMILIES, "heritage", "imports"] :
            step[1].kind === "imports" || step[1].kind === "re-exports" ? ["imports"] : [`relation:${step[1].kind}`];
        case "where": {
            const attrs = step[1]?.attrs ?? {};
            const families = new Set();
            const hasWgsl = eligible.includes("wgsl");
            const hasTypeScript = eligible.includes("typescript");
            const hasRust = eligible.includes("rust") && (input.length === 0 || input.some(({ provider }) => provider === "rust"));
            if (hasWgsl) {
                if (attrs.helperEquivalenceVersion !== undefined || attrs.helperEquivalenceForm !== undefined) {
                    families.add(`wgsl:canonical:ir:helper-equivalence:${String(attrs.helperEquivalenceVersion ?? "naga-30.0.2-v1")}`);
                }
                if (attrs.isTrivial !== undefined)
                    families.add("wgsl:canonical:ir:30.0.2");
                else if (attrs.canonicalKind === "naga-ir") {
                    families.add(attrs.canonicalVersion === undefined ? "wgsl:canonical:ir" : `wgsl:canonical:ir:${attrs.canonicalVersion}`);
                }
                else if (attrs.canonicalForm !== undefined || attrs.canonicalVersion !== undefined)
                    families.add("wgsl:canonical");
            }
            if (hasTypeScript && attrs.literalValue !== undefined)
                families.add("style:literal-value");
            if (eligible.includes("rust") && needsRustModulePath(step[1]))
                families.add("rust:module-path");
            if (hasRust) {
                for (const [key, value] of Object.entries(attrs)) {
                    if (value === undefined)
                        continue;
                    if (RUST_MODULE_ATTRS.has(key))
                        families.add("rust:module");
                    if (RUST_ARCHITECTURE_ATTRS.has(key))
                        families.add("rust:architecture");
                    if (RUST_CARGO_ATTRS.has(key))
                        families.add("crates");
                    const optInFamily = RUST_OPT_IN_ATTRS.get(key);
                    if (optInFamily !== undefined)
                        families.add(optInFamily);
                    if (key === "inCfgTest") {
                        families.add(input.length > 0 && input.every(({ kind, subkind }) => kind === "site" && subkind === "use")
                            ? "site:use" : "rust:architecture");
                    }
                }
            }
            return [...families];
        }
        case "imports":
        case "importedBy":
        case "reachable": return ["imports"];
        case "heritage": return ["heritage"];
        case "dependencies": return ["dependencies"];
        default: return [];
    }
};
const familyProviders = (step) => {
    if (step[0] === "extensions" && step[1]?.kind === "git-history-by-file")
        return ["git-history"];
    if (step[0] === "extensions" && step[1]?.kind === "cpu-profile-by-function")
        return ["cpu-profile"];
    if (step[0] === "packages" && step[1]?.kind === "external")
        return ["typescript", "rust"];
    if (step[0] === "packages" && step[1]?.kind === "crate")
        return ["rust"];
    if (step[0] === "extensions" && step[1]?.kind === "cargo-lint")
        return ["rust"];
    if (step[0] === "sites" && step[1]?.kind === "import")
        return ["typescript", "wgsl", ...(0, languages_1.treeSitterLanguageEntries)().map(({ id }) => id)];
    if (step[0] !== "where")
        return undefined;
    const attrs = step[1]?.attrs ?? {};
    const owners = new Set();
    if (attrs.helperEquivalenceVersion !== undefined || attrs.helperEquivalenceForm !== undefined ||
        attrs.isTrivial !== undefined || attrs.canonicalKind === "naga-ir" ||
        attrs.canonicalForm !== undefined || attrs.canonicalVersion !== undefined)
        owners.add("wgsl");
    if (attrs.literalValue !== undefined)
        owners.add("typescript");
    if (needsRustModulePath(step[1]) || Object.entries(attrs).some(([key, value]) => value !== undefined &&
        (RUST_MODULE_ATTRS.has(key) || RUST_ARCHITECTURE_ATTRS.has(key) || RUST_CARGO_ATTRS.has(key) ||
            RUST_OPT_IN_ATTRS.has(key) || key === "inCfgTest"))) {
        owners.add("rust");
    }
    return owners.size > 0 ? [...owners] : undefined;
};
exports.familyProviders = familyProviders;
/**
 * The providers whose facts a step can depend on: those of the set it works on; at the start, every provider, except
 * that a `files` glob only concerns providers with a source file it matches, so a failed Rust provider does not
 * disturb a query scoped to TypeScript paths.
 */
const eligibleFor = (store, step, input, previous) => {
    const owners = (0, exports.familyProviders)(step);
    const eligibleOwner = (provider) => owners?.includes(provider) === true || (provider !== "git-history" && provider !== "cpu-profile");
    if (input !== undefined && input.length > 0) {
        const providers = new Set(input.map(({ provider }) => provider).filter(eligibleOwner));
        if (previous.declarations.length > 0 && (step[0] === "files" || familyOf(step, input, [...providers]).some((family) => family === "imports" || family === "site:import" || family === "site")))
            providers.add("typescript");
        if (step[0] === "where" && needsRustModulePath(step[1]) && previous.providers.has("rust"))
            providers.add("rust");
        const matched = owners === undefined ? [] : [...providers].filter((provider) => owners.includes(provider));
        return matched.length === 0 ? [...providers] : matched;
    }
    if (input !== undefined) {
        const providers = [...previous.providers].filter(eligibleOwner);
        const matched = owners === undefined ? [] : providers.filter((provider) => owners.includes(provider));
        return providers.filter((provider) => (matched.length === 0 || matched.includes(provider)) &&
            (previous.entityProviders.has(provider) || [...(store.universe.get(provider) ?? [])].some((file) => previous.paths.has(file)) ||
                (previous.entityProviders.size === 0 && previous.paths.size === 0)));
    }
    const filesFilter = step[0] === "files" ? (0, capture_limits_1.filesStepFilter)(step) : undefined;
    if (filesFilter?.crate !== undefined)
        return store.providers.filter((provider) => provider === "rust");
    if (step[0] === "dependencies")
        return store.providers.filter((provider) => provider === "rust");
    const providers = store.providers.filter(eligibleOwner);
    const scopedOwners = owners !== undefined && providers.some((provider) => owners.includes(provider)) ? owners : undefined;
    if (filesFilter?.globs === undefined)
        return providers.filter((provider) => scopedOwners === undefined || scopedOwners.includes(provider));
    const patterns = filesFilter.globs.map(source_globs_1.globRegex);
    return providers.filter((provider) => (scopedOwners === undefined || scopedOwners.includes(provider)) && (store.universe.get(provider)?.some((file) => patterns.some((pattern) => pattern.test(file))) ||
        store.limits.some((limit) => limit.pathKind === "directory" && limit.location !== undefined &&
            (0, capture_limits_1.couldContainMatchingSource)(store, limit.location.file, provider, (file) => patterns.some((pattern) => pattern.test(file)), filesFilter.globs)) ||
        (store.universe.get(provider)?.length === 0 && !store.collected.get(provider)?.has("module") &&
            filesFilter.globs.some((glob) => (0, capture_limits_1.providerCouldMatchGlob)(store, provider, glob)))));
};
exports.eligibleFor = eligibleFor;
const uncollected = (store, step, index, eligible, input) => eligible.flatMap((provider) => {
    const families = familyOf(step, input, step[0] === "where" ? [provider] : eligible);
    return families.filter((family) => (family !== "git-history-by-file" || provider === "git-history") &&
        (family !== "cpu-profile-by-function" || provider === "cpu-profile") &&
        !hasFamily(store.collected.get(provider) ?? new Set(), family, provider)).map((family) => ({
        detail: `${provider} collects no ${family} facts (step ${index + 1}, ${(0, steps_1.labelOf)(step)}), so an empty answer would not mean none exist`,
        kind: "not-collected", provider,
    }));
});
const matchesFamily = (families, family) => families.some((item) => item === family || (item !== "wgsl:canonical" && family !== "wgsl:canonical" &&
    (item.startsWith(`${family}:`) || family.startsWith(`${item}:`))));
const hasFamily = (collected, family, provider) => family === "declaration:exported" ? ["typescript", "rust", "go", "python"].includes(provider) : collected.has(family);
const extensionLimits = (store, step, eligible, input, output, selection) => {
    const families = familyOf(step, input, eligible);
    if (families.length === 0)
        return [];
    const reverse = step[0] === "importedBy" || step[0] === "sources";
    const typeOnly = step[0] === "imports" || step[0] === "importedBy" || step[0] === "reachable" ? step[1]?.typeOnly : undefined;
    return store.limits.filter((limit) => {
        const scope = store.scopeOf(limit);
        if (scope === undefined || !families.some((family) => scope.families.some((candidate) => matchesFamily([candidate], family))))
            return false;
        if (limit.provider !== undefined && !eligible.includes(limit.provider))
            return false;
        if (limit.relation === "imports" && typeOnly !== undefined && limit.typeOnly !== undefined && limit.typeOnly !== typeOnly)
            return false;
        if (limit.relation === "imports" && scope.subjects !== undefined) {
            const sites = scope.subjects;
            return selection.traversed.some(({ site }) => site !== undefined && sites.includes(site));
        }
        if (!selection.scoped)
            return true;
        if (step[0] === "members" && limit.provider === "go" && scope.subjects !== undefined)
            return input.some(({ id }) => scope.subjects?.includes(id));
        if (scope.subjects !== undefined || scope.paths !== undefined) {
            return (scope.subjects?.some((id) => selection.entityIds.has(id)) ?? false) ||
                (scope.paths?.some((file) => selection.paths.has(file)) ?? false);
        }
        if (reverse && (limit.kind === "parse-error" || limit.kind === "unresolved-import" || limit.relation === "imports"))
            return true;
        if (limit.location === undefined)
            return true;
        if (limit.kind === "not-collected" && limit.relation === "imports") {
            const file = limit.location.file;
            return selection.declarations.includes(file) || input.some(({ location }) => location.file === file) ||
                (step[0] === "reachable" && output.some(({ location }) => location.file === file));
        }
        if (limit.pathKind === "directory")
            return selection.paths.has(limit.location.file) || [...selection.paths].some((file) => file.startsWith(`${limit.location.file}/`));
        if (limit.targetFile !== undefined)
            return selection.paths.has(limit.targetFile);
        return !store.universe.get(limit.provider ?? "")?.includes(limit.location.file) || selection.paths.has(limit.location.file);
    });
};
const boundaryLimits = (store, step, input, output) => {
    const [name] = step;
    if (name !== "imports" && name !== "reachable" && name !== "targets")
        return [];
    if (name === "imports" && step[1]?.external === true)
        return [];
    const typeOnly = step[0] === "imports" || step[0] === "reachable" ? step[1]?.typeOnly : undefined;
    const subjects = name === "reachable" ? [...input, ...output] : input;
    const consumerFiles = new Set(subjects.flatMap((entity) => store.moduleOf(entity) ?? []).map(({ location }) => location.file));
    const sites = new Set(input.filter(({ kind }) => kind === "site").map(({ location }) => `${location.file}:${location.line}:${location.column}`));
    return store.limits.filter(({ kind, location, targetFile, typeOnly: edgeType, relation }) => kind === "uncaptured" && location !== undefined && targetFile !== undefined &&
        (name === "targets" ? relation === "symbols" && sites.has(`${location.file}:${location.line}:${location.column ?? 1}`)
            : relation !== "symbols" && consumerFiles.has(location.file)) &&
        (typeOnly === undefined || edgeType === undefined || typeOnly === edgeType));
};
/** Limits produced while evaluating one query step. */
const stepLimits = (store, step, index, eligible, input, output, selection) => {
    const limits = uncollected(store, step, index, eligible, input ?? []);
    limits.push(...(0, capture_limits_1.repositoryInventoryLimits)(store, step));
    if ((step[0] === "targets" || step[0] === "sources" || step[0] === "sites") &&
        !(step[0] !== "sites" && step[1]?.kind === "extension-link") &&
        store.provenance.dependencyTypes === "off" && eligible.includes("typescript")) {
        limits.push({ detail: "installed dependency types are off, so calls into packages stay unresolved", kind: "dependency-types-off", provider: "typescript" });
    }
    limits.push(...(0, capture_limits_1.captureLimitsForStep)(store, step, index, eligible, familyOf(step, input ?? [], eligible)));
    limits.push(...extensionLimits(store, step, eligible, input ?? [], output, selection));
    limits.push(...boundaryLimits(store, step, input ?? [], output));
    limits.push(...(0, call_limits_1.refusedCallLimits)(store, step, index, eligible, input, output));
    return limits;
};
exports.stepLimits = stepLimits;
/** Combines step limits with store limits relevant to the visited scope and touched providers. */
const collectLimits = (store, accumulated, scope, touched, reverseProviders = new Set()) => {
    const unresolved = store.limits.filter((limit) => {
        if (store.familiesOf(limit) !== undefined)
            return false;
        const providerTouched = limit.provider === undefined || touched.has(limit.provider);
        const inReverse = reverseProviders.size > 0 && (limit.provider === undefined || reverseProviders.has(limit.provider));
        if (limit.kind === "parse-error") {
            if (!providerTouched)
                return false;
            const affectedFile = limit.targetFile ?? limit.location?.file;
            return affectedFile === undefined || scope.has(affectedFile) || inReverse;
        }
        if (limit.kind === "unresolved-import" || limit.kind === "unresolved-use") {
            if (!providerTouched)
                return false;
            return limit.location === undefined || scope.has(limit.location.file) || inReverse;
        }
        if (limit.kind === "uncaptured")
            return (0, capture_limits_1.isRelevantUncaptured)(store, limit, touched, scope);
        return providerTouched;
    });
    const seen = new Set();
    return [...accumulated, ...unresolved].filter((limit) => {
        const key = JSON.stringify(limit);
        return seen.has(key) ? false : (seen.add(key), true);
    });
};
exports.collectLimits = collectLimits;
