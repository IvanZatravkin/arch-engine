/** Purpose: Public contracts for the captured-source WGSL provider. */
export { createNagaOnlyWgslParser, createWgslParser } from "./bridge";
export type {
  WgslByteSpan, WgslIrBinding, WgslIrCall, WgslIrEntryAccess, WgslIrEntryAccessMode, WgslIrEntryIo,
  WgslIrEntryPoint, WgslIrFunction, WgslIrResourceClass, WgslIrSpan, WgslIrStage, WgslIrStorageAccess,
  WgslIrStruct, WgslIrStructField, WgslParser, WgslParserResult, WgslSyntaxBinding, WgslSyntaxCall,
  WgslSyntaxFunction, WgslSyntaxResult,
} from "./bridge";
export { createWgslFactsQuery, wgslFactsKey } from "./facts";
export type {
  WgslCallFact, WgslErrorSpanFact, WgslFacts, WgslFileFact, WgslFunctionFact, WgslIrBindingFact, WgslIrEntryPointFact,
  WgslIrStructFact, WgslPosition,
} from "./facts";
export { createWeslResolver } from "./wesl";
export type {
  WeslContextResolver, WgslImportFact, WgslImportResolution, WgslWeslFileResult, WgslWeslLimit,
} from "./wesl";
export { wgsl } from "./provider";
export type { WgslProviderOptions } from "./provider";
export type { WgslComposeRule, WgslPreambleSource } from "./compose";
export { normaliseWgsl } from "./normalise";
export type { WgslNormaliseOptions } from "./normalise";
