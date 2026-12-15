/** Purpose: Collect WGSL syntax facts and separately labelled Naga structural facts from captured text. */
import { defineFactKey, type FactQuery, type QueryContext } from "../querying";

import type { WgslByteSpan, WgslIrCall, WgslIrFunction, WgslParser, WgslSyntaxBinding, WgslSyntaxFunction } from "./bridge";
import type { WgslIrBinding, WgslIrEntryPoint, WgslIrSpan, WgslIrStruct } from "./ir-contracts";
import { createWeslContext, type WgslImportFact, type WgslWeslLimit } from "./wesl";
import { composeWeslFile, type WgslComposeRule } from "./compose";
import { irContractOffsets, mapErrorSpans, mapIrContracts, positionsFor } from "./spans";

export { createWeslResolver } from "./wesl";
export type { WeslContextResolver, WgslImportFact, WgslImportResolution, WgslWeslLimit } from "./wesl";

export interface WgslPosition {
  readonly line: number;
  readonly column: number;
}

export interface WgslCallFact {
  readonly name: string;
  readonly shape: "expression" | "statement";
  readonly nameSpanValid: boolean;
  readonly nameSpan: WgslByteSpan;
  readonly phrase: WgslByteSpan;
  readonly start?: WgslPosition;
  readonly end?: WgslPosition;
}

export interface WgslFunctionFact {
  readonly name: string;
  readonly stage?: "vertex" | "fragment" | "compute";
  readonly stageConflict: boolean;
  readonly bindings: readonly WgslSyntaxBinding[];
  readonly filePath: string;
  readonly span: WgslByteSpan;
  readonly start?: WgslPosition;
  readonly end?: WgslPosition;
  readonly calls: readonly WgslCallFact[];
  readonly irCalls?: readonly WgslIrCall[];
  readonly isTrivial?: boolean;
  readonly canonicalForm?: string;
  readonly helperEquivalenceVersion?: "naga-30.0.2-v1";
  readonly helperEquivalenceForm?: string;
  readonly helperEquivalenceError?: string;
}

export interface WgslIrBindingFact extends WgslIrBinding {
  readonly start?: WgslPosition;
  readonly end?: WgslPosition;
}

export interface WgslIrStructFact extends WgslIrStruct {
  readonly start?: WgslPosition;
  readonly end?: WgslPosition;
}

export interface WgslIrEntryPointFact extends WgslIrEntryPoint {
  readonly start?: WgslPosition;
  readonly end?: WgslPosition;
}

export interface WgslErrorSpanFact {
  readonly span: WgslIrSpan;
  readonly start?: WgslPosition;
  readonly end?: WgslPosition;
}

export interface WgslFileFact {
  readonly filePath: string;
  readonly functions: readonly WgslFunctionFact[];
  readonly types: readonly string[];
  readonly bindings?: readonly WgslIrBindingFact[];
  readonly structs?: readonly WgslIrStructFact[];
  readonly entryPoints?: readonly WgslIrEntryPointFact[];
  readonly imports?: readonly WgslImportFact[];
  readonly weslLimits?: readonly WgslWeslLimit[];
  readonly error?: string;
  readonly unavailable?: string;
  readonly gap?: { readonly family: string; readonly count: number };
  readonly irError?: string;
  readonly irMessage?: string;
  readonly helperEquivalenceVersion?: "naga-30.0.2-v1";
  readonly irErrorSpans?: readonly WgslErrorSpanFact[];
  readonly irOnly?: {
    readonly unavailable: string;
    readonly weslCompiled?: boolean;
    readonly functions: readonly (WgslIrFunction & { readonly start?: WgslPosition; readonly end?: WgslPosition })[];
    readonly bindings?: readonly WgslIrBindingFact[];
    readonly structs?: readonly WgslIrStructFact[];
    readonly entryPoints?: readonly WgslIrEntryPointFact[];
    readonly error?: string;
    readonly message?: string;
    readonly errorSpans?: readonly WgslErrorSpanFact[];
  };
}

export interface WgslFacts {
  readonly files: readonly WgslFileFact[];
  readonly syntaxCollected: boolean;
}

export const wgslFactsKey = defineFactKey<WgslFacts>("wgsl");
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

const stagesOf = (func: WgslSyntaxFunction): Pick<WgslFunctionFact, "stage" | "stageConflict"> => {
  if (func.stages.length === 0) return { stageConflict: false };
  if (func.stages.length !== 1) return { stageConflict: true };
  const [stage] = func.stages;
  if (stage === "vertex" || stage === "fragment" || stage === "compute") return { stage, stageConflict: false };
  return { stageConflict: true };
};

const hasNameSpan = (bytes: Uint8Array, span: WgslByteSpan, name: string): boolean => {
  if (span[0] < 0 || span[1] < span[0] || span[1] > bytes.length) return false;
  try {
    return decoder.decode(bytes.subarray(span[0], span[1])) === name;
  } catch {
    return false;
  }
};

const mapFile = (context: QueryContext, parser: WgslParser, shaders: ReturnType<typeof createWeslContext>, filePath: string,
  compose: readonly WgslComposeRule[]): WgslFileFact => {
  const source = context.files.text(filePath);
  if (source === undefined) return { filePath, types: [], functions: [], unavailable: "WGSL source is absent from the captured snapshot" };
  const wesl = shaders.resolve(filePath, source);
  const weslFields = { imports: wesl.imports, weslLimits: wesl.limits };
  let parsed: ReturnType<typeof composeWeslFile>;
  try {
    parsed = composeWeslFile(context.files, parser, compose, filePath, source, wesl.root, shaders.shaderPaths);
  } catch (error) {
    return { filePath, types: [], functions: [], ...weslFields, unavailable: error instanceof Error ? error.message : String(error) };
  }
  if ("compositionUnavailable" in parsed) return { filePath, types: [], functions: [], ...weslFields, unavailable: parsed.compositionUnavailable };
  if ("syntaxUnavailable" in parsed) {
    const ir = parsed.ir;
    const functions = ir.ok ? ir.functions : [];
    const positions = positionsFor(source, [
      ...functions.flatMap(({ span }) => [span.start, span.end]),
      ...irContractOffsets(ir),
    ]);
    return {
      filePath,
      types: [],
      functions: [],
      ...weslFields,
      ...(parsed.ir.ok && parsed.ir.helperEquivalenceVersion !== undefined
        ? { helperEquivalenceVersion: parsed.ir.helperEquivalenceVersion } : {}),
      irOnly: {
        unavailable: parsed.syntaxUnavailable,
        ...(/\.wesl$/iu.test(filePath) && parser.compileWesl ? { weslCompiled: true } : {}),
        functions: functions.map((fact) => ({
          ...fact,
          start: positions.get(fact.span.start),
          end: positions.get(fact.span.end),
        })),
        ...mapIrContracts(ir, positions),
        ...(!ir.ok && ir.errorSpans !== undefined ? { errorSpans: mapErrorSpans(ir, positions) } : {}),
        ...(!ir.ok ? { error: ir.error, ...(ir.message === undefined ? {} : { message: ir.message }) } : {}),
      },
    };
  }
  if ("error" in parsed.syntax) return { filePath, types: [], functions: [], ...weslFields, error: parsed.syntax.error };
  if ("gap" in parsed.syntax) {
    return { filePath, types: [], functions: [], ...weslFields, gap: { family: parsed.syntax.family, count: parsed.syntax.count } };
  }

  const positions = positionsFor(source, [
    ...parsed.syntax.functions.flatMap(({ span, calls }) => [
      span[0], span[1], ...calls.flatMap(({ phrase }) => [phrase[0], phrase[1]]),
    ]),
    ...irContractOffsets(parsed.ir),
  ]);
  const bytes = encoder.encode(source);
  const ir = parsed.ir?.ok === true ? parsed.ir.functions : [];
  const syntaxCounts = new Map<string, number>();
  const irCounts = new Map<string, number>();
  for (const fact of parsed.syntax.functions) syntaxCounts.set(fact.name, (syntaxCounts.get(fact.name) ?? 0) + 1);
  for (const fact of ir) irCounts.set(fact.name, (irCounts.get(fact.name) ?? 0) + 1);
  const syntaxByName = new Map<string, WgslSyntaxFunction>(
    parsed.syntax.functions.filter(({ name }) => syntaxCounts.get(name) === 1).map((func) => [func.name, func]),
  );
  const irByName = new Map<string, WgslIrFunction>(ir.filter(({ name }) =>
    syntaxCounts.get(name) === 1 && irCounts.get(name) === 1).map((fact) => [fact.name, fact]));
  const functions = parsed.syntax.functions.map((func): WgslFunctionFact => {
    const irFact = irByName.get(func.name);
    return {
      ...stagesOf(func),
      name: func.name,
      bindings: func.bindings,
      filePath,
      span: func.span,
      start: positions.get(func.span[0]),
      end: positions.get(func.span[1]),
      calls: func.calls.map((call) => ({
        ...call,
        nameSpanValid: hasNameSpan(bytes, call.nameSpan, call.name),
        start: positions.get(call.phrase[0]),
        end: positions.get(call.phrase[1]),
      })),
      ...(irFact === undefined ? {} : {
        canonicalForm: irFact.canonicalForm,
        ...(irFact.stage === null ? {
          helperEquivalenceError: irFact.helperEquivalenceError,
          helperEquivalenceForm: irFact.helperEquivalenceForm,
          helperEquivalenceVersion: irFact.helperEquivalenceVersion,
        } : {}),
        isTrivial: irFact.isTrivial, irCalls: irFact.calls,
      }),
    };
  });
  return {
    filePath,
    types: parsed.syntax.types,
    functions,
    ...weslFields,
    ...mapIrContracts(parsed.ir, positions, syntaxByName),
    ...(parsed.ir?.ok === false ? { irError: parsed.ir.error } : {}),
    ...(parsed.ir?.ok === true && parsed.ir.helperEquivalenceVersion !== undefined
      ? { helperEquivalenceVersion: parsed.ir.helperEquivalenceVersion } : {}),
    ...(parsed.ir?.ok === false && parsed.ir.message !== undefined ? { irMessage: parsed.ir.message } : {}),
    ...(parsed.ir?.ok === false && parsed.ir.errorSpans !== undefined ? { irErrorSpans: mapErrorSpans(parsed.ir, positions) } : {}),
  };
};

export const createWgslFactsQuery = (parser: WgslParser, weslRoot?: string, compose: readonly WgslComposeRule[] = []): FactQuery<WgslFacts> => ({
  collect: (context) => {
    const shaders = createWeslContext(context, weslRoot);
    return [{
      files: context.sourceModules.map(({ filePath }) => mapFile(context, parser, shaders, filePath, compose)),
      syntaxCollected: parser.syntaxAvailable !== false,
    }];
  },
  key: wgslFactsKey,
});
