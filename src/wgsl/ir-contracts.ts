/** Purpose: Type contracts, validators, and decoders for WGSL Naga IR bindings, structs, and entry points. */

export interface WgslIrSpan {
  readonly start: number;
  readonly end: number;
}

export type WgslIrResourceClass =
  | "sampled-texture"
  | "sampler"
  | "uniform-buffer"
  | "storage-texture"
  | "storage-buffer"
  | "other";

export type WgslIrStorageAccess = "load" | "store" | "load_store" | "atomic";
export type WgslIrEntryAccessMode = "read" | "write" | "read_write";
export type WgslIrStage = "vertex" | "fragment" | "compute" | "other";

export interface WgslIrBinding {
  readonly name: string | null;
  readonly group: number;
  readonly binding: number;
  readonly addressSpace: string;
  readonly storageAccess: WgslIrStorageAccess | null;
  readonly resourceClass: WgslIrResourceClass;
  readonly wgslType: string;
  readonly structName: string | null;
  readonly span: WgslIrSpan;
}

export interface WgslIrStructField {
  readonly name: string;
  readonly wgslType: string;
}

export interface WgslIrStruct {
  readonly name: string;
  readonly span: WgslIrSpan;
  readonly fields: readonly WgslIrStructField[];
}

export interface WgslIrEntryIo {
  readonly name: string | null;
  readonly wgslType: string;
  readonly binding: string | null;
}

export interface WgslIrEntryAccess {
  readonly group: number;
  readonly binding: number;
  readonly name: string | null;
  readonly access: WgslIrEntryAccessMode;
}

export interface WgslIrEntryPoint {
  readonly name: string;
  readonly stage: WgslIrStage;
  readonly span: WgslIrSpan;
  readonly inputs: readonly WgslIrEntryIo[];
  readonly outputs: readonly WgslIrEntryIo[];
  readonly accesses: readonly WgslIrEntryAccess[];
}

export interface WgslIrContracts {
  readonly bindings: readonly WgslIrBinding[];
  readonly structs: readonly WgslIrStruct[];
  readonly entryPoints: readonly WgslIrEntryPoint[];
}

interface NagaBindingResponse {
  readonly name: string | null;
  readonly group: number;
  readonly binding: number;
  readonly address_space: string;
  readonly storage_access: WgslIrStorageAccess | null;
  readonly resource_class: WgslIrResourceClass;
  readonly wgsl_type: string;
  readonly struct_name: string | null;
  readonly span: WgslIrSpan;
}

interface NagaStructResponse {
  readonly name: string;
  readonly span: WgslIrSpan;
  readonly fields: readonly { readonly name: string; readonly wgsl_type: string }[];
}

interface NagaEntryPointResponse {
  readonly name: string;
  readonly stage: WgslIrStage;
  readonly span: WgslIrSpan;
  readonly inputs: readonly { readonly name: string | null; readonly wgsl_type: string; readonly binding: string | null }[];
  readonly outputs: readonly { readonly name: string | null; readonly wgsl_type: string; readonly binding: string | null }[];
  readonly accesses: readonly { readonly group: number; readonly binding: number; readonly name: string | null; readonly access: WgslIrEntryAccessMode }[];
}

const resourceClasses = new Set<string>([
  "sampled-texture", "sampler", "uniform-buffer", "storage-texture", "storage-buffer", "other",
]);
const storageAccesses = new Set<string>(["load", "store", "load_store", "atomic"]);
const entryAccessModes = new Set<string>(["read", "write", "read_write"]);
const entryStages = new Set<string>(["vertex", "fragment", "compute", "other"]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isNonNegInt = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const isNullableString = (value: unknown): value is string | null =>
  value === null || typeof value === "string";

const isIrSpan = (value: unknown): value is WgslIrSpan =>
  isRecord(value) && isNonNegInt(value.start) && isNonNegInt(value.end) && value.end >= value.start;

const isNagaBinding = (value: unknown): value is NagaBindingResponse => isRecord(value) &&
  isNullableString(value.name) && isNonNegInt(value.group) && isNonNegInt(value.binding) &&
  typeof value.address_space === "string" &&
  (value.storage_access === null || (typeof value.storage_access === "string" && storageAccesses.has(value.storage_access))) &&
  typeof value.resource_class === "string" && resourceClasses.has(value.resource_class) &&
  typeof value.wgsl_type === "string" && isNullableString(value.struct_name) && isIrSpan(value.span);

const isNagaStruct = (value: unknown): value is NagaStructResponse => isRecord(value) &&
  typeof value.name === "string" && isIrSpan(value.span) && Array.isArray(value.fields) &&
  value.fields.every((field) => isRecord(field) && typeof field.name === "string" && typeof field.wgsl_type === "string");

const isNagaEntryIo = (value: unknown): boolean => isRecord(value) &&
  isNullableString(value.name) && typeof value.wgsl_type === "string" && isNullableString(value.binding);

const isNagaEntryAccess = (value: unknown): boolean => isRecord(value) &&
  isNonNegInt(value.group) && isNonNegInt(value.binding) && isNullableString(value.name) &&
  typeof value.access === "string" && entryAccessModes.has(value.access);

const isNagaEntryPoint = (value: unknown): value is NagaEntryPointResponse => isRecord(value) &&
  typeof value.name === "string" && typeof value.stage === "string" && entryStages.has(value.stage) &&
  isIrSpan(value.span) && Array.isArray(value.inputs) && value.inputs.every(isNagaEntryIo) &&
  Array.isArray(value.outputs) && value.outputs.every(isNagaEntryIo) &&
  Array.isArray(value.accesses) && value.accesses.every(isNagaEntryAccess);

export interface WgslHelperEquivalence {
  readonly version: "naga-30.0.2-v1";
  readonly functions: readonly { readonly form?: string; readonly error?: string }[];
}

/** Preserve legacy IR when a bridge's optional helper-equivalence capability is absent or malformed. */
export const decodeNagaHelperEquivalence = (
  result: Record<string, unknown>, functions: readonly unknown[],
): WgslHelperEquivalence | undefined => {
  if (result.helper_equivalence_version !== "naga-30.0.2-v1") return undefined;
  const decoded: { readonly form?: string; readonly error?: string }[] = [];
  for (const value of functions) {
    if (!isRecord(value)) return undefined;
    const form = value.helper_equivalence_form;
    const error = value.helper_equivalence_error;
    if (form === undefined && (value.helper_equivalence_version === undefined || value.helper_equivalence_version === result.helper_equivalence_version)) {
      decoded.push({ error: typeof error === "string" && error.trim() ? error : "no form returned" });
    } else if (value.helper_equivalence_version === result.helper_equivalence_version &&
      typeof form === "string" && form.trim() && error === undefined) decoded.push({ form });
    else return undefined;
  }
  return { version: "naga-30.0.2-v1", functions: decoded };
};

export const decodeNagaContracts = (result: Record<string, unknown>): WgslIrContracts => {
  if (!Array.isArray(result.bindings) || !result.bindings.every(isNagaBinding) ||
    !Array.isArray(result.structs) || !result.structs.every(isNagaStruct) ||
    !Array.isArray(result.entry_points) || !result.entry_points.every(isNagaEntryPoint)) {
    throw new Error("Naga bridge returned incomplete IR contract facts");
  }
  return {
    bindings: result.bindings.map((item) => ({
      addressSpace: item.address_space,
      binding: item.binding,
      group: item.group,
      name: item.name,
      resourceClass: item.resource_class,
      span: item.span,
      storageAccess: item.storage_access,
      structName: item.struct_name,
      wgslType: item.wgsl_type,
    })),
    structs: result.structs.map((item) => ({
      fields: item.fields.map((field) => ({ name: field.name, wgslType: field.wgsl_type })),
      name: item.name,
      span: item.span,
    })),
    entryPoints: result.entry_points.map((item) => ({
      accesses: item.accesses,
      inputs: item.inputs.map((io) => ({ binding: io.binding, name: io.name, wgslType: io.wgsl_type })),
      name: item.name,
      outputs: item.outputs.map((io) => ({ binding: io.binding, name: io.name, wgslType: io.wgsl_type })),
      span: item.span,
      stage: item.stage,
    })),
  };
};

export const decodeNagaError = (result: Record<string, unknown>): {
  readonly message?: string;
  readonly errorSpans?: readonly WgslIrSpan[];
} => {
  if (result.message !== undefined && typeof result.message !== "string") throw new Error("Naga bridge returned an invalid bare error message");
  if (result.error_spans === undefined) return typeof result.message === "string" ? { message: result.message } : {};
  if (!Array.isArray(result.error_spans) || !result.error_spans.every(isIrSpan)) {
    throw new Error("Naga bridge returned invalid error spans");
  }
  return { ...(typeof result.message === "string" ? { message: result.message } : {}), errorSpans: result.error_spans };
};
