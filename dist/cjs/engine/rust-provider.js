"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.rust = void 0;
/** Purpose: Collect Rust facts and wire their provider output. */
const source_globs_1 = require("../core/source-globs");
const querying_1 = require("../querying");
const rust_1 = require("../rust");
const cargo_1 = require("../rust/cargo");
const syntax_1 = require("../rust/syntax");
const architecture_1 = require("../rust/architecture");
const normalise_rust_1 = require("./normalise-rust");
const normalise_rust_architecture_1 = require("./normalise-rust-architecture");
const normalise_rust_calls_1 = require("./normalise-rust-calls");
const normalise_source_tree_1 = require("./normalise-source-tree");
const extensions_1 = require("./extensions");
const cache_1 = require("./cache");
const provider_1 = require("./provider");
/** Rust records per-file module errors as limits and keeps collecting the rest of the snapshot. */
const rust = (options) => ({
    collect(files) {
        const globs = options.globs ?? provider_1.providerGlobs.rust;
        const skip = options.excludedDirectories ?? provider_1.excluded;
        const moduleKindMatchers = (options.moduleKinds ?? []).map((rule) => ({ kind: rule.kind, pattern: (0, source_globs_1.globRegex)(rule.glob) }));
        const sourceModules = (0, provider_1.sourcesOf)(files, globs, skip).map((mod) => ({
            filePath: mod.filePath,
            kind: moduleKindMatchers.find(({ pattern }) => pattern.test(mod.filePath))?.kind ?? "production",
        }));
        const parser = (0, syntax_1.cachedRustParser)(options.parser);
        try {
            const context = (0, provider_1.contextFor)(files, sourceModules, undefined);
            const cargoAvailable = (0, cargo_1.hasCargoParser)();
            const cargo = cargoAvailable ? (0, cargo_1.buildRustCargoFacts)(files) : undefined;
            const crateInputs = cargo?.crates.map((crate) => ({ ...crate, name: crate.packageName })) ?? [];
            const crateDependencies = cargo?.dependencies ?? [];
            const moduleLimits = [];
            const useLimits = [];
            const queries = [
                (0, rust_1.createRustSourceTreeQuery)(parser, crateInputs, crateDependencies, (file, detail, targetFile, kind) => moduleLimits.push({ file, detail, ...(targetFile === undefined ? {} : { targetFile }), kind }), (limit) => useLimits.push(limit), options.inlineUsePaths === true, options.attributeAnchoredSpans === true),
                (0, rust_1.createRustSyntaxQuery)(parser), (0, architecture_1.createRustArchitectureQuery)(parser, {
                    rawProdLineCount: options.rawProdLineCount === true,
                    attributeAnchoredSpans: options.attributeAnchoredSpans === true,
                }), ...(options.extensions ?? []).map(extensions_1.queryOf),
            ];
            const catalog = (0, querying_1.collectFactCatalog)(context, queries);
            const sourceTree = catalog.read(querying_1.sourceTreeFactsKey)[0];
            const syntax = (0, normalise_rust_1.addRustSyntax)((0, normalise_source_tree_1.normaliseSourceTree)("rust", sourceTree), catalog.read(rust_1.rustSyntaxFactsKey));
            const parsed = (0, normalise_rust_architecture_1.addRustArchitecture)(syntax, catalog.read(architecture_1.rustArchitectureFactsKey), sourceTree);
            const seenParseLimits = new Set();
            const parseLimits = [
                ...moduleLimits,
                ...(0, rust_1.collectRustParseLimits)(parser, context).map(({ file, detail }) => ({ file, detail, targetFile: undefined, kind: "parse" })),
            ].filter(({ file, targetFile, kind }) => {
                const key = JSON.stringify([file, targetFile, kind === "module-path" ? "not-collected" : "parse-error"]);
                return seenParseLimits.has(key) ? false : (seenParseLimits.add(key), true);
            });
            const pathLimits = parseLimits.filter(({ kind }) => kind === "module-path").map(({ detail, file, targetFile }) => ({
                detail, kind: "not-collected", location: { file }, provider: "rust", ...(targetFile === undefined ? {} : { targetFile }),
            }));
            const parseErrors = parseLimits.filter(({ kind }) => kind !== "module-path");
            const parseErrorLimits = parseErrors.map(({ detail, file, targetFile }) => ({ detail,
                kind: "parse-error", location: { file }, provider: "rust", ...(targetFile === undefined ? {} : { targetFile }) }));
            const limits = [
                ...parseErrorLimits,
                ...pathLimits,
                ...useLimits.map(({ file, line, detail }) => ({ detail, kind: "unresolved-use", location: { file, line }, provider: "rust" })),
            ];
            const optInFamilies = [
                ...(options.rawProdLineCount === true ? ["rust:architecture:raw-line-count"] : []),
                ...(options.inlineUsePaths === true ? ["rust:use-inline-paths"] : []),
            ];
            const sourceLimitFamilies = new Map([
                ...(parsed.limitFamilies ?? []),
                ...parseErrors.map((limit, index) => [parseErrorLimits[index], [
                        "declaration", "imports", "member", "rust:architecture", "rust:module", "rust:module-path",
                        "site", "site:literal", "site:test-module", "site:use", "site:type-reference", "site:initializer",
                        "relation:calls", "crates", ...(limit.kind === "module" ? ["module"] : []), ...optInFamilies,
                    ]]),
            ]);
            const sourceLimitScopes = new Map(parsed.limitScopes ?? []);
            for (const limit of pathLimits)
                sourceLimitScopes.set(limit, { families: ["rust:module-path"], paths: [limit.location.file] });
            if (options.inlineUsePaths === true && !cargoAvailable) {
                const limit = {
                    detail: "rust:use-inline-paths is incomplete because the optional Cargo parser is unavailable",
                    kind: "not-collected", provider: "rust",
                };
                limits.push(limit);
                sourceLimitFamilies.set(limit, ["site:use", "rust:use-inline-paths"]);
            }
            const withCargo = (0, normalise_rust_1.addRustCargo)({ ...parsed, collected: new Set([...parsed.collected, "relation:calls", "rust:module-path", ...optInFamilies]), limitFamilies: sourceLimitFamilies, limitScopes: sourceLimitScopes,
                limits: [...parsed.limits, ...limits], universe: (0, provider_1.universeOf)(files, globs, skip) }, cargo, cargoAvailable);
            const callRelations = [];
            (0, normalise_rust_calls_1.normaliseRustCalls)(sourceTree.rustCallResolutions ?? [], withCargo.entities, callRelations);
            const withCalls = { ...withCargo, relations: [...withCargo.relations, ...callRelations] };
            return { catalog, factKeys: queries.map(({ key }) => key), output: (0, extensions_1.collectExtensions)(options.extensions ?? [], catalog, withCalls) };
        }
        finally {
            parser.dispose();
        }
    },
    configKey: options.parserKey === undefined || (0, extensions_1.extensionIds)(options.extensions) === undefined ? undefined : (0, cache_1.canonicalConfigKey)({
        cargo: (0, cargo_1.hasCargoParser)() ? "v2" : false,
        callResolution: "v2",
        rustArchitecture: "rust-architecture-u6-v2",
        modulePath: "v1",
        inlineModulePath: "v2",
        useResolution: "v3",
        rawProdLineCount: options.rawProdLineCount === true,
        inlineUsePaths: options.inlineUsePaths === true ? "v2" : false,
        attributeAnchoredSpans: options.attributeAnchoredSpans === true,
        excludedDirectories: options.excludedDirectories ?? provider_1.excluded,
        extensions: (0, extensions_1.extensionIds)(options.extensions),
        flags: provider_1.contextFlags,
        globs: options.globs ?? provider_1.providerGlobs.rust,
        moduleKinds: options.moduleKinds,
        name: "rust",
        parserKey: options.parserKey,
        selectionVersion: source_globs_1.SOURCE_SELECTION_VERSION,
    }),
    name: "rust",
    sourceGlobs: options.globs ?? provider_1.providerGlobs.rust,
    excludedDirectories: options.excludedDirectories ?? provider_1.excluded,
    sources: (files) => (0, provider_1.universeOf)(files, options.globs ?? provider_1.providerGlobs.rust, options.excludedDirectories ?? provider_1.excluded),
});
exports.rust = rust;
