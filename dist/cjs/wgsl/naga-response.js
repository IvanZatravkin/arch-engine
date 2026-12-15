"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.decodeNagaSuccess = void 0;
const ir_contracts_1 = require("./ir-contracts");
const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isNagaFunction = (value) => isRecord(value) &&
    typeof value.name === "string" && value.name.length > 0 &&
    (value.stage === null || value.stage === "vertex" || value.stage === "fragment" || value.stage === "compute" || value.stage === "other") &&
    typeof value.location_derived === "boolean" && typeof value.is_trivial === "boolean" && isRecord(value.span) &&
    typeof value.span.start === "number" && Number.isSafeInteger(value.span.start) && value.span.start >= 0 &&
    typeof value.span.end === "number" && Number.isSafeInteger(value.span.end) && value.span.end >= value.span.start &&
    typeof value.canonical_form === "string" && value.canonical_form.length > 0 &&
    value.canonical_kind === "naga-ir" && value.canonical_version === "30.0.2" &&
    value.canonical_certainty === "structural (IR)" && Array.isArray(value.calls) && value.calls.every((call) => isRecord(call) && (call.callee === null || typeof call.callee === "string") &&
    (call.target === null || typeof call.target === "string") &&
    (call.call_kind === "user" || call.call_kind === "builtin" || call.call_kind === "constructor" || call.call_kind === "unknown") &&
    isRecord(call.span) && typeof call.span.start === "number" && Number.isSafeInteger(call.span.start) && call.span.start >= 0 &&
    typeof call.span.end === "number" && Number.isSafeInteger(call.span.end) && call.span.end >= call.span.start);
const decodeNagaSuccess = (result, version) => {
    if (!Array.isArray(result.functions) || !result.functions.every(isNagaFunction)) {
        throw new Error("Naga bridge returned incomplete structural facts");
    }
    const contracts = (0, ir_contracts_1.decodeNagaContracts)(result);
    const functions = result.functions;
    const helper = (0, ir_contracts_1.decodeNagaHelperEquivalence)(result, functions);
    return {
        ok: true,
        version,
        ...(helper === undefined ? {} : { helperEquivalenceVersion: helper.version }),
        ...contracts,
        functions: functions.map((fact, index) => {
            const helperFact = helper?.functions[index];
            return {
                name: fact.name,
                span: fact.span,
                stage: fact.stage,
                locationDerived: fact.location_derived,
                isTrivial: fact.is_trivial,
                canonicalForm: fact.canonical_form,
                canonicalKind: fact.canonical_kind,
                canonicalVersion: fact.canonical_version,
                canonicalCertainty: fact.canonical_certainty,
                ...(helper === undefined ? {} : { helperEquivalenceVersion: helper.version }),
                ...(helperFact?.form === undefined ? {} : { helperEquivalenceForm: helperFact.form }),
                ...(helperFact?.error === undefined ? {} : { helperEquivalenceError: helperFact.error }),
                calls: fact.calls.map(({ callee, target, call_kind, span }) => ({ callee, target, callKind: call_kind, span })),
            };
        }),
    };
};
exports.decodeNagaSuccess = decodeNagaSuccess;
