/** Purpose: Expose the Rust architecture fact query through the Rust provider entry. */
import { defineFactKey, type FactQuery } from "../../querying";
import type { RustParser } from "../syntax";

import { collectRustArchitectureFacts, type RustArchitectureFileFacts, type RustArchitectureOptions } from "./facts";

export { collectRustArchitectureFacts } from "./facts";
export type {
  RustArchitectureDeclaration,
  RustArchitectureDeclarationKind,
  RustArchitectureFileFacts,
  RustArchitectureLimit,
  RustArchitectureMember,
  RustArchitectureOptions,
  RustArchitectureSite,
  RustArchitectureSpan,
  RustInitializerKind,
  RustLintAttributeKind,
  RustModuleMetrics,
  RustTypeContext,
  RustVariantKind,
  RustVisibility,
} from "./facts";

export const rustArchitectureFactsKey = defineFactKey<RustArchitectureFileFacts>("rust-architecture");

export const createRustArchitectureQuery = (parser: RustParser, options: RustArchitectureOptions = {}): FactQuery<RustArchitectureFileFacts> => ({
  cacheKey: JSON.stringify(["rust-architecture-u6-v2", options.rawProdLineCount === true, options.attributeAnchoredSpans === true]),
  collect: (context) => collectRustArchitectureFacts(parser, context, options),
  key: rustArchitectureFactsKey,
});
