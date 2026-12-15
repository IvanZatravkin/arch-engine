"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createWgslFactsQuery = exports.wgslFactsKey = exports.createWeslResolver = void 0;
/** Purpose: Collect WGSL syntax facts and separately labelled Naga structural facts from captured text. */
const querying_1 = require("../querying");
const wesl_1 = require("./wesl");
const compose_1 = require("./compose");
const spans_1 = require("./spans");
var wesl_2 = require("./wesl");
Object.defineProperty(exports, "createWeslResolver", { enumerable: true, get: function () { return wesl_2.createWeslResolver; } });
exports.wgslFactsKey = (0, querying_1.defineFactKey)("wgsl");
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const stagesOf = (func) => {
    if (func.stages.length === 0)
        return { stageConflict: false };
    if (func.stages.length !== 1)
        return { stageConflict: true };
    const [stage] = func.stages;
    if (stage === "vertex" || stage === "fragment" || stage === "compute")
        return { stage, stageConflict: false };
    return { stageConflict: true };
};
const hasNameSpan = (bytes, span, name) => {
    if (span[0] < 0 || span[1] < span[0] || span[1] > bytes.length)
        return false;
    try {
        return decoder.decode(bytes.subarray(span[0], span[1])) === name;
    }
    catch {
        return false;
    }
};
const mapFile = (context, parser, shaders, filePath, compose) => {
    const source = context.files.text(filePath);
    if (source === undefined)
        return { filePath, types: [], functions: [], unavailable: "WGSL source is absent from the captured snapshot" };
    const wesl = shaders.resolve(filePath, source);
    const weslFields = { imports: wesl.imports, weslLimits: wesl.limits };
    let parsed;
    try {
        parsed = (0, compose_1.composeWeslFile)(context.files, parser, compose, filePath, source, wesl.root, shaders.shaderPaths);
    }
    catch (error) {
        return { filePath, types: [], functions: [], ...weslFields, unavailable: error instanceof Error ? error.message : String(error) };
    }
    if ("compositionUnavailable" in parsed)
        return { filePath, types: [], functions: [], ...weslFields, unavailable: parsed.compositionUnavailable };
    if ("syntaxUnavailable" in parsed) {
        const ir = parsed.ir;
        const functions = ir.ok ? ir.functions : [];
        const positions = (0, spans_1.positionsFor)(source, [
            ...functions.flatMap(({ span }) => [span.start, span.end]),
            ...(0, spans_1.irContractOffsets)(ir),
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
                ...(0, spans_1.mapIrContracts)(ir, positions),
                ...(!ir.ok && ir.errorSpans !== undefined ? { errorSpans: (0, spans_1.mapErrorSpans)(ir, positions) } : {}),
                ...(!ir.ok ? { error: ir.error, ...(ir.message === undefined ? {} : { message: ir.message }) } : {}),
            },
        };
    }
    if ("error" in parsed.syntax)
        return { filePath, types: [], functions: [], ...weslFields, error: parsed.syntax.error };
    if ("gap" in parsed.syntax) {
        return { filePath, types: [], functions: [], ...weslFields, gap: { family: parsed.syntax.family, count: parsed.syntax.count } };
    }
    const positions = (0, spans_1.positionsFor)(source, [
        ...parsed.syntax.functions.flatMap(({ span, calls }) => [
            span[0], span[1], ...calls.flatMap(({ phrase }) => [phrase[0], phrase[1]]),
        ]),
        ...(0, spans_1.irContractOffsets)(parsed.ir),
    ]);
    const bytes = encoder.encode(source);
    const ir = parsed.ir?.ok === true ? parsed.ir.functions : [];
    const syntaxCounts = new Map();
    const irCounts = new Map();
    for (const fact of parsed.syntax.functions)
        syntaxCounts.set(fact.name, (syntaxCounts.get(fact.name) ?? 0) + 1);
    for (const fact of ir)
        irCounts.set(fact.name, (irCounts.get(fact.name) ?? 0) + 1);
    const syntaxByName = new Map(parsed.syntax.functions.filter(({ name }) => syntaxCounts.get(name) === 1).map((func) => [func.name, func]));
    const irByName = new Map(ir.filter(({ name }) => syntaxCounts.get(name) === 1 && irCounts.get(name) === 1).map((fact) => [fact.name, fact]));
    const functions = parsed.syntax.functions.map((func) => {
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
        ...(0, spans_1.mapIrContracts)(parsed.ir, positions, syntaxByName),
        ...(parsed.ir?.ok === false ? { irError: parsed.ir.error } : {}),
        ...(parsed.ir?.ok === true && parsed.ir.helperEquivalenceVersion !== undefined
            ? { helperEquivalenceVersion: parsed.ir.helperEquivalenceVersion } : {}),
        ...(parsed.ir?.ok === false && parsed.ir.message !== undefined ? { irMessage: parsed.ir.message } : {}),
        ...(parsed.ir?.ok === false && parsed.ir.errorSpans !== undefined ? { irErrorSpans: (0, spans_1.mapErrorSpans)(parsed.ir, positions) } : {}),
    };
};
const createWgslFactsQuery = (parser, weslRoot, compose = []) => ({
    collect: (context) => {
        const shaders = (0, wesl_1.createWeslContext)(context, weslRoot);
        return [{
                files: context.sourceModules.map(({ filePath }) => mapFile(context, parser, shaders, filePath, compose)),
                syntaxCollected: parser.syntaxAvailable !== false,
            }];
    },
    key: exports.wgslFactsKey,
});
exports.createWgslFactsQuery = createWgslFactsQuery;
