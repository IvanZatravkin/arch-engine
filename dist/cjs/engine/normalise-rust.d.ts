/** Purpose: Add Rust's string literals and test modules, which the source tree does not carry, to a normalised provider. */
import type { RustSyntaxFact } from "../rust";
import type { RustCargoFacts } from "../rust/cargo";
import type { ProviderOutput } from "./store";
/** A literal sits in the narrowest declaration whose span holds it, else in its module. */
export declare const addRustSyntax: (tree: ProviderOutput, syntax: readonly RustSyntaxFact[]) => ProviderOutput;
/** Attach captured Cargo membership and dependency relations to the unified Rust provider output. */
export declare const addRustCargo: (tree: ProviderOutput, cargo: RustCargoFacts | undefined, cargoParserAvailable: boolean) => ProviderOutput;
