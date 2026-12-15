"use strict";
/** Purpose: Type contracts, validators, and decoders for WGSL Naga IR bindings, structs, and entry points. */
Object.defineProperty(exports, "__esModule", { value: true });
exports.decodeNagaError = exports.decodeNagaContracts = exports.decodeNagaHelperEquivalence = void 0;
const resourceClasses = new Set([
    "sampled-texture", "sampler", "uniform-buffer", "storage-texture", "storage-buffer", "other",
]);
const storageAccesses = new Set(["load", "store", "load_store", "atomic"]);
const entryAccessModes = new Set(["read", "write", "read_write"]);
const entryStages = new Set(["vertex", "fragment", "compute", "other"]);
const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isNonNegInt = (value) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isNullableString = (value) => value === null || typeof value === "string";
const isIrSpan = (value) => isRecord(value) && isNonNegInt(value.start) && isNonNegInt(value.end) && value.end >= value.start;
const isNagaBinding = (value) => isRecord(value) &&
    isNullableString(value.name) && isNonNegInt(value.group) && isNonNegInt(value.binding) &&
    typeof value.address_space === "string" &&
    (value.storage_access === null || (typeof value.storage_access === "string" && storageAccesses.has(value.storage_access))) &&
    typeof value.resource_class === "string" && resourceClasses.has(value.resource_class) &&
    typeof value.wgsl_type === "string" && isNullableString(value.struct_name) && isIrSpan(value.span);
const isNagaStruct = (value) => isRecord(value) &&
    typeof value.name === "string" && isIrSpan(value.span) && Array.isArray(value.fields) &&
    value.fields.every((field) => isRecord(field) && typeof field.name === "string" && typeof field.wgsl_type === "string");
const isNagaEntryIo = (value) => isRecord(value) &&
    isNullableString(value.name) && typeof value.wgsl_type === "string" && isNullableString(value.binding);
const isNagaEntryAccess = (value) => isRecord(value) &&
    isNonNegInt(value.group) && isNonNegInt(value.binding) && isNullableString(value.name) &&
    typeof value.access === "string" && entryAccessModes.has(value.access);
const isNagaEntryPoint = (value) => isRecord(value) &&
    typeof value.name === "string" && typeof value.stage === "string" && entryStages.has(value.stage) &&
    isIrSpan(value.span) && Array.isArray(value.inputs) && value.inputs.every(isNagaEntryIo) &&
    Array.isArray(value.outputs) && value.outputs.every(isNagaEntryIo) &&
    Array.isArray(value.accesses) && value.accesses.every(isNagaEntryAccess);
/** Preserve legacy IR when a bridge's optional helper-equivalence capability is absent or malformed. */
const decodeNagaHelperEquivalence = (result, functions) => {
    if (result.helper_equivalence_version !== "naga-30.0.2-v1")
        return undefined;
    const decoded = [];
    for (const value of functions) {
        if (!isRecord(value))
            return undefined;
        const form = value.helper_equivalence_form;
        const error = value.helper_equivalence_error;
        if (form === undefined && (value.helper_equivalence_version === undefined || value.helper_equivalence_version === result.helper_equivalence_version)) {
            decoded.push({ error: typeof error === "string" && error.trim() ? error : "no form returned" });
        }
        else if (value.helper_equivalence_version === result.helper_equivalence_version &&
            typeof form === "string" && form.trim() && error === undefined)
            decoded.push({ form });
        else
            return undefined;
    }
    return { version: "naga-30.0.2-v1", functions: decoded };
};
exports.decodeNagaHelperEquivalence = decodeNagaHelperEquivalence;
const decodeNagaContracts = (result) => {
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
exports.decodeNagaContracts = decodeNagaContracts;
const decodeNagaError = (result) => {
    if (result.message !== undefined && typeof result.message !== "string")
        throw new Error("Naga bridge returned an invalid bare error message");
    if (result.error_spans === undefined)
        return typeof result.message === "string" ? { message: result.message } : {};
    if (!Array.isArray(result.error_spans) || !result.error_spans.every(isIrSpan)) {
        throw new Error("Naga bridge returned invalid error spans");
    }
    return { ...(typeof result.message === "string" ? { message: result.message } : {}), errorSpans: result.error_spans };
};
exports.decodeNagaError = decodeNagaError;
