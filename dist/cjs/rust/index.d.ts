import { type FactQuery, type SourceTreeFacts } from "../querying";
import { type RustSyntaxFact } from "./facts";
import { type RustCrateInput, type RustCrateUseDependency } from "./modules";
import { type RustParser } from "./syntax";
export { RUST_PARSER_ASSET, rustParserWasmPath } from "./wasm";
export { collectRustCrateTree } from "./crate-tree";
export type { RustCrateTree, RustTreeAnchor, RustTreeCrate, RustTreeDependency, RustTreeLimit, RustTreeLimitKind, RustTreeModule, RustTreeUse, RustTreeWorkspace, } from "./crate-tree";
export { collectRustArchitectureFacts, createRustArchitectureQuery, rustArchitectureFactsKey } from "./architecture";
export type { RustArchitectureDeclaration, RustArchitectureFileFacts, RustArchitectureLimit, RustArchitectureSite, RustArchitectureSpan } from "./architecture";
export type { RustArchitectureOptions } from "./architecture";
export type { RustArchitectureDeclarationKind, RustArchitectureMember, RustInitializerKind, RustLintAttributeKind, RustModuleMetrics, RustTypeContext, RustVariantKind, RustVisibility, } from "./architecture/support";
export type { RustCrateRootKind, RustUseResolution, RustUseSiteFact } from "../querying/source-tree-facts";
export type { RustCallResolutionFact } from "./call-resolution";
export { type RustStringLiteralFact, type RustSyntaxFact, type RustTestModuleFact } from "./facts";
export { cachedRustParser, type RustParser, type RustSyntaxNode, type RustSyntaxTree } from "./syntax";
/** Key of the facts read by `createRustSyntaxQuery`. */
export declare const rustSyntaxFactsKey: import("../querying").FactKey<RustSyntaxFact>;
export declare const collectRustParseLimits: (parser: RustParser, context: import("../querying").QueryContext) => readonly {
    readonly file: string;
    readonly detail: string;
}[];
/**
 * Creates the `source-tree` query for a Rust crate set; register it instead of the TypeScript `sourceTreeQuery`
 * (one `source-tree` query per run). Source globs select `.rs` files, and each must be reachable by `mod` from a crate
 * root (`#[path]` and `#[cfg]`-alternate declarations are handled). Facts: modules with file-level declarations (`exported` means exactly `pub`), directories, and `use`
 * edges between module files. Classes, inheritance, exports and object maps stay empty. Without `reportModuleLimit`, it
 * throws on a `mod` with no file in the population, a file no crate root reaches, or `super` above a crate root; with
 * limit callbacks, affected files and unresolved `use` paths are recorded as limits and collection continues.
 */
export declare const createRustSourceTreeQuery: (parser: RustParser, crates?: readonly RustCrateInput[], dependencies?: readonly RustCrateUseDependency[], reportModuleLimit?: (file: string, detail: string, targetFile?: string, kind?: "parse" | "module" | "module-path") => void, reportUseLimit?: (limit: {
    readonly file: string;
    readonly line: number;
    readonly detail: string;
}) => void, inlineUsePaths?: boolean, attributeAnchoredSpans?: boolean) => FactQuery<SourceTreeFacts>;
/**
 * Creates the query for `rustSyntaxFactsKey`: every string literal (with its text and whether it sits inside a macro or
 * test code) and every `#[cfg(test)]` module, so a rule can decide which literals are SQL and where tests may live.
 * It parses each population file itself and needs no module tree.
 */
export declare const createRustSyntaxQuery: (parser: RustParser) => FactQuery<RustSyntaxFact>;
