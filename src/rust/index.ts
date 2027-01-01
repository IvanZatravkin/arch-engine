/**
 * Purpose: Provide Rust source facts for architecture rules, read from tree-sitter syntax trees.
 *
 * The caller owns parser setup: await web-tree-sitter's `Parser.init()`, load `rustParserWasmPath()` with `Language.load`,
 * call `setLanguage`, and pass the `Parser`. The grammar is bundled; web-tree-sitter remains an optional peer dependency.
 */
import path from "node:path";

import { collectDirectories, sourceModuleFact } from "../querying/source-tree";
import { canonicalPath, defineFactKey, sourceTreeFactsKey, type FactQuery, type SourceTreeFacts } from "../querying";

import { moduleAst, syntaxFacts, type RustSyntaxFact } from "./facts";
import { loadRustModules, resolveRustUses, type RustCrateInput, type RustCrateUseDependency, type RustModule } from "./modules";
import { cachedRustParser, withParsedRust, type RustParser } from "./syntax";
export { RUST_PARSER_ASSET, rustParserWasmPath } from "./wasm";
export { collectRustCrateTree } from "./crate-tree";
export type {
  RustCrateTree, RustTreeAnchor, RustTreeCrate, RustTreeDependency, RustTreeLimit, RustTreeLimitKind,
  RustTreeModule, RustTreeUse, RustTreeWorkspace,
} from "./crate-tree";
export { collectRustArchitectureFacts, createRustArchitectureQuery, rustArchitectureFactsKey } from "./architecture";
export type { RustArchitectureDeclaration, RustArchitectureFileFacts, RustArchitectureLimit, RustArchitectureSite, RustArchitectureSpan } from "./architecture";
export type { RustArchitectureOptions } from "./architecture";
export type {
  RustArchitectureDeclarationKind,
  RustArchitectureMember,
  RustInitializerKind,
  RustLintAttributeKind,
  RustModuleMetrics,
  RustTypeContext,
  RustVariantKind,
  RustVisibility,
} from "./architecture/support";
export type { RustCrateRootKind, RustUseResolution, RustUseSiteFact } from "../querying/source-tree-facts";
export type { RustCallResolutionFact } from "./call-resolution";

export { type RustStringLiteralFact, type RustSyntaxFact, type RustTestModuleFact } from "./facts";
export { cachedRustParser, type RustParser, type RustSyntaxNode, type RustSyntaxTree } from "./syntax";

/** Key of the facts read by `createRustSyntaxQuery`. */
export const rustSyntaxFactsKey = defineFactKey<RustSyntaxFact>("rust-syntax");

export const collectRustParseLimits = (parser: RustParser, context: import("../querying").QueryContext): readonly { readonly file: string; readonly detail: string }[] =>
  context.sourceModules.flatMap(({ filePath }) => {
    const text = context.files.text(filePath);
    if (text === undefined) return [];
    const parsed = parser.parse(text);
    try {
      const root = parsed?.rootNode;
      return root === undefined || root.hasError
        ? [{ file: filePath, detail: root === undefined ? "Rust parser returned no syntax tree" : "tree-sitter-rust recovered from parse errors; some facts in this file may be missing" }]
        : [];
    } finally {
      parsed?.delete?.();
    }
  });

/**
 * Creates the `source-tree` query for a Rust crate set; register it instead of the TypeScript `sourceTreeQuery`
 * (one `source-tree` query per run). Source globs select `.rs` files, and each must be reachable by `mod` from a crate
 * root (`#[path]` and `#[cfg]`-alternate declarations are handled). Facts: modules with file-level declarations (`exported` means exactly `pub`), directories, and `use`
 * edges between module files. Classes, inheritance, exports and object maps stay empty. Without `reportModuleLimit`, it
 * throws on a `mod` with no file in the population, a file no crate root reaches, or `super` above a crate root; with
 * limit callbacks, affected files and unresolved `use` paths are recorded as limits and collection continues.
 */
export const createRustSourceTreeQuery = (
  parser: RustParser,
  crates: readonly RustCrateInput[] = [],
  dependencies: readonly RustCrateUseDependency[] = [],
  reportModuleLimit?: (file: string, detail: string, targetFile?: string, kind?: "parse" | "module" | "module-path") => void,
  reportUseLimit?: (limit: { readonly file: string; readonly line: number; readonly detail: string }) => void,
  inlineUsePaths = false,
  attributeAnchoredSpans = false,
): FactQuery<SourceTreeFacts> => ({
  cacheKey: JSON.stringify(["rust-source-tree-u6-v7", inlineUsePaths === true, attributeAnchoredSpans === true]),
  collect(context) {
    const localParser = cachedRustParser(parser, false);
    try {
      const loaded = loadRustModules(context, localParser, crates, reportModuleLimit);
      const byFile = new Map<string, RustModule[]>();
      for (const mod of loaded) {
        const group = byFile.get(mod.filePath) ?? [];
        group.push(mod);
        byFile.set(mod.filePath, group);
      }
      const modules = [...byFile.values()].map((group) => {
        const first = group[0]!;
        const isCrateRoot = group.some((mod) => mod.isCrateRoot);
        const crateRootKind = group.find((mod) => mod.crateRootKind !== undefined)?.crateRootKind;
        const allReachableViaCfgTest = group.every((mod) => mod.allReachableViaCfgTest);
        const submoduleTargets = Object.assign({}, ...group.map((mod) => mod.submoduleTargets)) as Record<string, string>;
        return sourceModuleFact(
          context,
          { filePath: first.filePath, kind: first.kind },
          canonicalPath(context.files, path.join(context.rootDirectory, first.filePath)),
          moduleAst(first.tree, first.filePath, context.includeEndPositions, attributeAnchoredSpans),
          {
            allReachableViaCfgTest,
            ...(crateRootKind === undefined ? {} : { crateRootKind }),
            isCrateRoot,
            ...(first.modulePath === undefined ? {} : { modulePath: first.modulePath }),
            submoduleTargets,
          },
        );
      });
      const useLimits: { file: string; line: number; detail: string }[] = [];
      const { callResolutions: rustCallResolutions, edges: consumers, useSites: rustUses } = resolveRustUses(
        loaded,
        useLimits,
        dependencies,
        crates,
        reportModuleLimit === undefined && reportUseLimit === undefined,
        inlineUsePaths,
      );
      if (reportUseLimit !== undefined) for (const limit of useLimits) reportUseLimit(limit);
      return [{
        classes: [],
        consumers,
        declarations: modules.flatMap(({ ast }) => ast.declarations),
        directories: collectDirectories(context, modules),
        exports: [],
        inheritance: [],
        modules,
        objectMaps: [],
        rustCallResolutions,
        rustUses,
      }];
    } finally {
      localParser.dispose();
    }
  },
  key: sourceTreeFactsKey,
});

/**
 * Creates the query for `rustSyntaxFactsKey`: every string literal (with its text and whether it sits inside a macro or
 * test code) and every `#[cfg(test)]` module, so a rule can decide which literals are SQL and where tests may live.
 * It parses each population file itself and needs no module tree.
 */
export const createRustSyntaxQuery = (parser: RustParser): FactQuery<RustSyntaxFact> => ({
  collect: (context) => context.sourceModules.flatMap(({ filePath }) =>
    withParsedRust(parser, context, filePath, (root) => syntaxFacts(root, filePath, context.includeEndPositions))),
  key: rustSyntaxFactsKey,
});
