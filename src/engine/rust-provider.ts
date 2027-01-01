/** Purpose: Collect Rust facts and wire their provider output. */
import { SOURCE_SELECTION_VERSION, globRegex } from "../core/source-globs";
import { collectFactCatalog, sourceTreeFactsKey, type FactQuery } from "../querying";
import type { SourceModuleKind } from "../querying/source-tree";
import { collectRustParseLimits, createRustSourceTreeQuery, createRustSyntaxQuery, rustSyntaxFactsKey, type RustParser } from "../rust";
import { buildRustCargoFacts, hasCargoParser } from "../rust/cargo";
import { cachedRustParser } from "../rust/syntax";
import { createRustArchitectureQuery, rustArchitectureFactsKey } from "../rust/architecture";
import { addRustCargo, addRustSyntax } from "./normalise-rust";
import { addRustArchitecture } from "./normalise-rust-architecture";
import { normaliseRustCalls } from "./normalise-rust-calls";
import { normaliseSourceTree } from "./normalise-source-tree";
import { collectExtensions, extensionIds, queryOf } from "./extensions";
import { canonicalConfigKey } from "./cache";
import type { Limit, Relation } from "./schema";
import { contextFor, contextFlags, excluded, providerGlobs, sourcesOf, universeOf, type EngineProvider, type ProviderOptions } from "./provider";
export interface RustModuleKindRule {
  readonly glob: string;
  readonly kind: SourceModuleKind;
}

export interface RustProviderOptions extends ProviderOptions {
  readonly parser: RustParser;
  readonly parserKey?: string;
  readonly moduleKinds?: readonly RustModuleKindRule[];
  readonly rawProdLineCount?: boolean;
  readonly inlineUsePaths?: boolean;
  readonly attributeAnchoredSpans?: boolean;
}

/** Rust records per-file module errors as limits and keeps collecting the rest of the snapshot. */
export const rust = (options: RustProviderOptions): EngineProvider => ({
  collect(files) {
    const globs = options.globs ?? providerGlobs.rust;
    const skip = options.excludedDirectories ?? excluded;
    const moduleKindMatchers = (options.moduleKinds ?? []).map((rule) => ({ kind: rule.kind, pattern: globRegex(rule.glob) }));
    const sourceModules = sourcesOf(files, globs, skip).map((mod) => ({
      filePath: mod.filePath,
      kind: moduleKindMatchers.find(({ pattern }) => pattern.test(mod.filePath))?.kind ?? "production",
    }));
    const parser = cachedRustParser(options.parser);
    try {
    const context = contextFor(files, sourceModules, undefined);
    const cargoAvailable = hasCargoParser();
    const cargo = cargoAvailable ? buildRustCargoFacts(files) : undefined;
    const crateInputs = cargo?.crates.map((crate) => ({ ...crate, name: crate.packageName })) ?? [];
    const crateDependencies = cargo?.dependencies ?? [];
    const moduleLimits: { file: string; detail: string; targetFile?: string; kind?: "parse" | "module" | "module-path" }[] = [];
    const useLimits: { file: string; line: number; detail: string }[] = [];
    const queries: FactQuery<unknown>[] = [
      createRustSourceTreeQuery(
        parser,
        crateInputs,
        crateDependencies,
        (file, detail, targetFile, kind) => moduleLimits.push({ file, detail, ...(targetFile === undefined ? {} : { targetFile }), kind }),
        (limit) => useLimits.push(limit),
        options.inlineUsePaths === true,
        options.attributeAnchoredSpans === true,
      ),
      createRustSyntaxQuery(parser), createRustArchitectureQuery(parser, {
        rawProdLineCount: options.rawProdLineCount === true,
        attributeAnchoredSpans: options.attributeAnchoredSpans === true,
      }), ...(options.extensions ?? []).map(queryOf),
    ];
    const catalog = collectFactCatalog(context, queries);
    const sourceTree = catalog.read(sourceTreeFactsKey)[0];
    const syntax = addRustSyntax(normaliseSourceTree("rust", sourceTree), catalog.read(rustSyntaxFactsKey));
    const parsed = addRustArchitecture(syntax, catalog.read(rustArchitectureFactsKey), sourceTree);
    const seenParseLimits = new Set<string>();
    const parseLimits: { file: string; detail: string; targetFile?: string; kind?: "parse" | "module" | "module-path" }[] = [
      ...moduleLimits,
      ...collectRustParseLimits(parser, context).map(({ file, detail }) => ({ file, detail, targetFile: undefined, kind: "parse" as const })),
    ].filter(({ file, targetFile, kind }) => {
      const key = JSON.stringify([file, targetFile, kind === "module-path" ? "not-collected" : "parse-error"]);
      return seenParseLimits.has(key) ? false : (seenParseLimits.add(key), true);
    });
    const pathLimits = parseLimits.filter(({ kind }) => kind === "module-path").map(({ detail, file, targetFile }) => ({
      detail, kind: "not-collected" as const, location: { file }, provider: "rust", ...(targetFile === undefined ? {} : { targetFile }),
    }));
    const parseErrors = parseLimits.filter(({ kind }) => kind !== "module-path");
    const parseErrorLimits = parseErrors.map(({ detail, file, targetFile }) => ({ detail,
      kind: "parse-error" as const, location: { file }, provider: "rust", ...(targetFile === undefined ? {} : { targetFile }) }));
    const limits: Limit[] = [
      ...parseErrorLimits,
      ...pathLimits,
      ...useLimits.map(({ file, line, detail }) => ({ detail, kind: "unresolved-use" as const, location: { file, line }, provider: "rust" })),
    ];
    const optInFamilies = [
      ...(options.rawProdLineCount === true ? ["rust:architecture:raw-line-count"] : []),
      ...(options.inlineUsePaths === true ? ["rust:use-inline-paths"] : []),
    ];
    const sourceLimitFamilies = new Map<Limit, readonly string[]>([
      ...(parsed.limitFamilies ?? []),
      ...parseErrors.map((limit, index) => [parseErrorLimits[index]!, [
        "declaration", "imports", "member", "rust:architecture", "rust:module", "rust:module-path",
        "site", "site:literal", "site:test-module", "site:use", "site:type-reference", "site:initializer",
        "relation:calls", "crates", ...(limit.kind === "module" ? ["module"] : []), ...optInFamilies,
      ]] as const),
    ]);
    const sourceLimitScopes = new Map(parsed.limitScopes ?? []);
    for (const limit of pathLimits) sourceLimitScopes.set(limit, { families: ["rust:module-path"], paths: [limit.location.file] });
    if (options.inlineUsePaths === true && !cargoAvailable) {
      const limit: Limit = {
        detail: "rust:use-inline-paths is incomplete because the optional Cargo parser is unavailable",
        kind: "not-collected", provider: "rust",
      };
      limits.push(limit);
      sourceLimitFamilies.set(limit, ["site:use", "rust:use-inline-paths"]);
    }
    const withCargo = addRustCargo(
      { ...parsed, collected: new Set([...parsed.collected, "relation:calls", "rust:module-path", ...optInFamilies]), limitFamilies: sourceLimitFamilies, limitScopes: sourceLimitScopes,
        limits: [...parsed.limits, ...limits], universe: universeOf(files, globs, skip) },
      cargo,
      cargoAvailable,
    );
    const callRelations: Relation[] = [];
    normaliseRustCalls(sourceTree.rustCallResolutions ?? [], withCargo.entities, callRelations);
    const withCalls = { ...withCargo, relations: [...withCargo.relations, ...callRelations] };
    return { catalog, factKeys: queries.map(({ key }) => key), output: collectExtensions(options.extensions ?? [], catalog, withCalls) };
    } finally {
      parser.dispose();
    }
  },
  configKey: options.parserKey === undefined || extensionIds(options.extensions) === undefined ? undefined : canonicalConfigKey({
    cargo: hasCargoParser() ? "v2" : false,
    callResolution: "v2",
    rustArchitecture: "rust-architecture-u6-v2",
    modulePath: "v1",
    inlineModulePath: "v2",
    useResolution: "v3",
    rawProdLineCount: options.rawProdLineCount === true,
    inlineUsePaths: options.inlineUsePaths === true ? "v2" : false,
    attributeAnchoredSpans: options.attributeAnchoredSpans === true,
    excludedDirectories: options.excludedDirectories ?? excluded,
    extensions: extensionIds(options.extensions),
    flags: contextFlags,
    globs: options.globs ?? providerGlobs.rust,
    moduleKinds: options.moduleKinds,
    name: "rust",
    parserKey: options.parserKey,
    selectionVersion: SOURCE_SELECTION_VERSION,
  }),
  name: "rust",
  sourceGlobs: options.globs ?? providerGlobs.rust,
  excludedDirectories: options.excludedDirectories ?? excluded,
  sources: (files) => universeOf(files, options.globs ?? providerGlobs.rust, options.excludedDirectories ?? excluded),
});
