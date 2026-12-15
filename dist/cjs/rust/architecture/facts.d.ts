/** Purpose: Collect Rust architecture facts from one captured source tree. */
import type { QueryContext } from "../../querying";
import { type RustParser } from "../syntax";
import { type RustArchitectureFileFacts, type RustArchitectureOptions } from "./support";
export type { RustArchitectureDeclaration, RustArchitectureDeclarationKind, RustArchitectureFileFacts, RustArchitectureLimit, RustArchitectureMember, RustArchitectureOptions, RustArchitectureSite, RustArchitectureSpan, RustInitializerKind, RustLintAttributeKind, RustModuleMetrics, RustTypeContext, RustVariantKind, RustVisibility } from "./support";
/** Collects one fact bundle per selected captured Rust file; it does not read the host filesystem. */
export declare const collectRustArchitectureFacts: (parser: RustParser, context: QueryContext, options?: RustArchitectureOptions) => readonly RustArchitectureFileFacts[];
export declare const rustArchitectureFamilies: readonly ["site:call", "site:unsafe", "site:lint-attribute", "site:ignored-test", "site:type-reference", "site:initializer", "member", "rust:architecture"];
