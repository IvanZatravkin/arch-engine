/** Purpose: Expose the Rust architecture fact query through the Rust provider entry. */
import { type FactQuery } from "../../querying";
import type { RustParser } from "../syntax";
import { type RustArchitectureFileFacts, type RustArchitectureOptions } from "./facts";
export { collectRustArchitectureFacts } from "./facts";
export type { RustArchitectureDeclaration, RustArchitectureDeclarationKind, RustArchitectureFileFacts, RustArchitectureLimit, RustArchitectureMember, RustArchitectureOptions, RustArchitectureSite, RustArchitectureSpan, RustInitializerKind, RustLintAttributeKind, RustModuleMetrics, RustTypeContext, RustVariantKind, RustVisibility, } from "./facts";
export declare const rustArchitectureFactsKey: import("../../querying").FactKey<RustArchitectureFileFacts>;
export declare const createRustArchitectureQuery: (parser: RustParser, options?: RustArchitectureOptions) => FactQuery<RustArchitectureFileFacts>;
