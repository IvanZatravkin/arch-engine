/** Purpose: Adapt the injected syntax and Naga WASM modules to captured WGSL text. */
import {
  decodeNagaError,
  type WgslIrBinding, type WgslIrEntryPoint, type WgslIrSpan, type WgslIrStruct,
} from "./ir-contracts";
import { decodeNagaSuccess } from "./naga-response";
export type { WgslIrBinding, WgslIrEntryAccess, WgslIrEntryAccessMode, WgslIrEntryIo, WgslIrEntryPoint, WgslIrResourceClass, WgslIrSpan, WgslIrStage, WgslIrStorageAccess, WgslIrStruct, WgslIrStructField } from "./ir-contracts";

export type WgslByteSpan = readonly [start: number, end: number];

export interface WgslSyntaxCall {
  readonly name: string;
  readonly shape: "expression" | "statement";
  readonly nameSpan: WgslByteSpan;
  readonly phrase: WgslByteSpan;
}

export interface WgslSyntaxBinding {
  readonly kind: "parameter" | "local";
  readonly name: string;
  readonly nameSpan: WgslByteSpan;
}

export interface WgslSyntaxFunction {
  readonly name: string;
  readonly stages: readonly string[];
  readonly span: WgslByteSpan;
  readonly calls: readonly WgslSyntaxCall[];
  readonly bindings: readonly WgslSyntaxBinding[];
}

export type WgslSyntaxResult =
  | { readonly functions: readonly WgslSyntaxFunction[]; readonly aliases: readonly string[]; readonly types: readonly string[] }
  | { readonly gap: "unsupported-composition"; readonly family: string; readonly count: number }
  | { readonly error: string };

export interface WgslIrFunction {
  readonly name: string;
  readonly span: { readonly start: number; readonly end: number };
  readonly stage: "vertex" | "fragment" | "compute" | "other" | null;
  readonly locationDerived: boolean;
  readonly isTrivial: boolean;
  readonly canonicalForm: string;
  readonly canonicalKind: "naga-ir";
  readonly canonicalVersion: "30.0.2";
  readonly canonicalCertainty: "structural (IR)";
  readonly helperEquivalenceVersion?: "naga-30.0.2-v1";
  readonly helperEquivalenceForm?: string;
  readonly helperEquivalenceError?: string;
  readonly calls: readonly WgslIrCall[];
}

export interface WgslIrCall {
  readonly callee: string | null;
  readonly target: string | null;
  readonly callKind: "user" | "builtin" | "constructor" | "unknown";
  readonly span: { readonly start: number; readonly end: number };
}

export type WgslIrResult =
  | {
    readonly ok: true; readonly version: "30.0.2"; readonly helperEquivalenceVersion?: "naga-30.0.2-v1";
    readonly functions: readonly WgslIrFunction[];
    readonly bindings?: readonly WgslIrBinding[]; readonly structs?: readonly WgslIrStruct[]; readonly entryPoints?: readonly WgslIrEntryPoint[];
  }
  | { readonly ok: false; readonly version: "30.0.2"; readonly error: string; readonly message?: string;
    readonly errorSpans?: readonly { readonly start: number; readonly end: number }[] };

export type WgslParserResult =
  | { readonly syntax: WgslSyntaxResult; readonly ir?: WgslIrResult }
  | { readonly syntaxUnavailable: string; readonly ir: WgslIrResult };

type WeslResult =
  | { readonly source: string; readonly spans: ReadonlyMap<string, WgslByteSpan>;
      mapLabels(authored: string, labels: readonly WgslIrSpan[]): readonly WgslIrSpan[] }
  | Extract<WgslIrResult, { ok: false }>;

export interface WgslParser {
  compileWesl?(main: string, modules: readonly [string, string][]): WeslResult;
  readonly key: string;
  readonly syntaxAvailable?: boolean;
  parse(source: string): WgslParserResult;
}

interface SyntaxExports extends WebAssembly.Exports {
  readonly memory: WebAssembly.Memory;
  input(length: number): number;
  inspect(length: number): number;
  output(): number;
}

interface NagaExports extends WebAssembly.Exports {
  readonly memory: WebAssembly.Memory;
  allocate(size: number): number;
  release(pointer: number, size: number): void;
  compile_wesl(pointer: number, length: number): void;
  parse_wgsl(pointer: number, length: number): void;
  output_pointer(): number;
  output_length(): number;
  clear_output(): void;
}

const decoder = new TextDecoder("utf-8", { fatal: true });
const encoder = new TextEncoder();

const wasmU32 = (value: number): number => value >>> 0;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isString = (value: unknown): value is string => typeof value === "string";
const isStringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every(isString);

const isSpan = (value: unknown): value is WgslByteSpan => Array.isArray(value) && value.length === 2 &&
  typeof value[0] === "number" && Number.isSafeInteger(value[0]) && value[0] >= 0 &&
  typeof value[1] === "number" && Number.isSafeInteger(value[1]) && value[1] >= value[0];

const isSyntaxCall = (value: unknown): value is WgslSyntaxCall => isRecord(value) &&
  typeof value.name === "string" && (value.shape === "expression" || value.shape === "statement") &&
  isSpan(value.nameSpan) && isSpan(value.phrase) &&
  value.nameSpan[0] >= value.phrase[0] && value.nameSpan[1] <= value.phrase[1];

const isSyntaxBinding = (value: unknown): value is WgslSyntaxBinding => isRecord(value) &&
  (value.kind === "parameter" || value.kind === "local") && typeof value.name === "string" && isSpan(value.nameSpan);

const isSyntaxFunction = (value: unknown): value is WgslSyntaxFunction => isRecord(value) &&
  typeof value.name === "string" && isSpan(value.span) && Array.isArray(value.stages) && value.stages.every(isString) &&
  Array.isArray(value.calls) && value.calls.every(isSyntaxCall) &&
  Array.isArray(value.bindings) && value.bindings.every(isSyntaxBinding);

const checkedRange = (pointerValue: number, lengthValue: number, byteLength: number): [number, number] => {
  const pointer = wasmU32(pointerValue);
  const length = wasmU32(lengthValue);
  if (pointer + length > byteLength) throw new Error("WGSL parser returned a range outside its linear memory");
  return [pointer, length];
};

const syntaxParser = (wasm: Uint8Array): ((source: string) => WgslSyntaxResult) => {
  const module = new WebAssembly.Module(wasm);
  if (WebAssembly.Module.imports(module).length !== 0) throw new Error("WGSL syntax parser must not import host capabilities");
  const { exports } = new WebAssembly.Instance(module, {});
  const bridge = exports as SyntaxExports;

  return (source) => {
    const input = encoder.encode(source);
    if (input.byteLength > 0xffffffff) throw new Error("WGSL syntax input exceeds the WASM32 ABI range");
    const pointerValue = bridge.input(input.byteLength);
    const pointer = wasmU32(pointerValue);
    if (pointer === 0xffffffff) throw new Error("WGSL syntax parser could not allocate input memory");
    const [inputPointer] = checkedRange(pointerValue, input.byteLength, bridge.memory.buffer.byteLength);
    new Uint8Array(bridge.memory.buffer, inputPointer, input.byteLength).set(input);

    const outputLengthValue = bridge.inspect(input.byteLength);
    const outputLength = wasmU32(outputLengthValue);
    if (outputLengthValue < 0) throw new Error("WGSL syntax parser returned an invalid output length");
    const outputPointerValue = bridge.output();
    const [outputPointer, length] = checkedRange(outputPointerValue, outputLength, bridge.memory.buffer.byteLength);
    const parsed: unknown = JSON.parse(decoder.decode(new Uint8Array(bridge.memory.buffer, outputPointer, length)));
    if (!isRecord(parsed)) {
      throw new Error("WGSL syntax parser returned an invalid result");
    }
    if (typeof parsed.error === "string") {
      if (parsed.error.length === 0) throw new Error("WGSL syntax parser returned an empty parse error");
      return { error: parsed.error };
    }
    if (parsed.gap === "unsupported-composition" && typeof parsed.family === "string" && parsed.family.length > 0 &&
      typeof parsed.count === "number" && Number.isSafeInteger(parsed.count) && parsed.count > 0) {
      return { gap: parsed.gap, family: parsed.family, count: parsed.count };
    }
    const aliases = parsed.aliases;
    const types = parsed.types;
    if (!Array.isArray(parsed.functions) || !parsed.functions.every(isSyntaxFunction) ||
      !isStringArray(aliases) || !isStringArray(types)) {
      throw new Error("WGSL syntax parser returned incomplete source facts");
    }
    if (aliases.some((name) => !types.includes(name))) {
      throw new Error("WGSL syntax parser omitted an alias from its type inventory");
    }
    if (parsed.functions.some((func) => func.calls.some((call) =>
      call.phrase[0] < func.span[0] || call.phrase[1] > func.span[1]))) {
      throw new Error("WGSL syntax parser returned a call outside its function range");
    }
    return { functions: parsed.functions, aliases, types };
  };
};

const nagaParser = (wasm: Uint8Array) => {
  const module = new WebAssembly.Module(wasm);
  if (WebAssembly.Module.imports(module).length !== 0) throw new Error("Naga bridge must not import host capabilities");
  const { exports } = new WebAssembly.Instance(module, {});
  const bridge = exports as NagaExports;

  const invoke = (method: "parse_wgsl" | "compile_wesl", source: string) => {
    const input = encoder.encode(source);
    const pointer = bridge.allocate(input.byteLength);
    try {
      const [inputPointer, inputLength] = checkedRange(pointer, input.byteLength, bridge.memory.buffer.byteLength);
      new Uint8Array(bridge.memory.buffer, inputPointer, inputLength).set(input);
      bridge[method](pointer, input.byteLength);
      const outputLength = bridge.output_length();
      if (outputLength < 0) throw new Error("Naga bridge returned an invalid output length");
      const [outputPointer, checkedLength] = checkedRange(
        bridge.output_pointer(), outputLength, bridge.memory.buffer.byteLength,
      );
      const output = new Uint8Array(bridge.memory.buffer, outputPointer, checkedLength).slice();
      const parsed: unknown = JSON.parse(decoder.decode(output));
      if (!isRecord(parsed)) throw new Error("Naga bridge returned an invalid result");
      return parsed;
    } finally {
      bridge.release(pointer, input.byteLength);
      bridge.clear_output();
    }
  };
  const parseIr = (source: string): WgslIrResult => {
    const result = invoke("parse_wgsl", source);
    if (result.backend !== "naga-ir" || result.version !== "30.0.2") {
      throw new Error("Naga bridge returned an unsupported backend or version");
    }
    if (typeof result.error === "string") {
      if (result.error.length === 0) throw new Error("Naga bridge returned an empty parse error");
      return { ok: false, version: result.version, error: result.error, ...decodeNagaError(result) };
    }
    return decodeNagaSuccess(result, result.version);
  };
  const compileWesl = (main: string, modules: readonly [string, string][]): WeslResult => {
    const result = invoke("compile_wesl", JSON.stringify({ main, modules }));
    if (typeof result.error === "string" && result.error.length > 0) {
      return { ok: false, version: "30.0.2", ...decodeNagaError(result), error: `WESL compile error: ${result.error}`, message: result.error };
    }
    if (typeof result.source !== "string" || !isRecord(result.spans)) throw new Error("Invalid WESL compiler response");
    const spans = new Map<string, WgslByteSpan>();
    for (const [name, span] of Object.entries(result.spans)) {
      if (!isSpan(span)) throw new Error("Invalid WESL declaration span");
      spans.set(name, span);
    }
    return { source: result.source, spans, mapLabels(authored, labels) {
      const mapped = invoke("compile_wesl", JSON.stringify({ source: result.source, spans: result.spans, authored, labels }));
      const { errorSpans } = decodeNagaError(mapped);
      if (!errorSpans) throw new Error("Invalid WESL diagnostic response");
      return errorSpans;
    } };
  };
  return { parseIr, compileWesl: typeof bridge.compile_wesl === "function" ? compileWesl : undefined };
};

/** Both modules receive captured source only; syntax facts and Naga IR remain separate capabilities. */
export const createWgslParser = (syntaxWasm: Uint8Array, nagaWasm: Uint8Array, parserKey: string): WgslParser => {
  const parseSyntax = syntaxParser(syntaxWasm);
  const { parseIr, compileWesl } = nagaParser(nagaWasm);
  return {
    compileWesl,
    key: parserKey,
    syntaxAvailable: true,
    parse(source) {
      const syntax = parseSyntax(source);
      if ("error" in syntax || "gap" in syntax) return { syntax };
      try {
        return { syntax, ir: parseIr(source) };
      } catch (error) {
        return { syntax, ir: { ok: false, version: "30.0.2", error: error instanceof Error ? error.message : String(error) } };
      }
    },
  };
};

/** Used when the syntax artifact cannot be built; Naga facts never imply authored-call coverage. */
export const createNagaOnlyWgslParser = (nagaWasm: Uint8Array, parserKey: string): WgslParser => {
  const { parseIr, compileWesl } = nagaParser(nagaWasm);
  return {
    compileWesl,
    key: parserKey,
    syntaxAvailable: false,
    parse(source) {
      let ir: WgslIrResult;
      try {
        ir = parseIr(source);
      } catch (error) {
        ir = { ok: false, version: "30.0.2", error: error instanceof Error ? error.message : String(error) };
      }
      return { syntaxUnavailable: "wgsl-parse 0.6.0 is unavailable; authored declarations and calls were not collected", ir };
    },
  };
};
