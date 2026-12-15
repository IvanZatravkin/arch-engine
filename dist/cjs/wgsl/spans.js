"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.mapIrContracts = exports.mapErrorSpans = exports.irContractOffsets = exports.positionsFor = void 0;
const positionsFor = (source, requested) => {
    const remaining = new Set(requested);
    const positions = new Map();
    let byteOffset = 0;
    let line = 1;
    let column = 1;
    if (remaining.delete(0))
        positions.set(0, { line, column });
    if (remaining.size === 0)
        return positions;
    for (const character of source) {
        const firstCodeUnit = character.charCodeAt(0);
        byteOffset += character.length === 2 ? 4 : firstCodeUnit < 0x80 ? 1 : firstCodeUnit < 0x800 ? 2 : 3;
        for (let index = 0; index < character.length; index++) {
            if (character[index] === "\n") {
                line++;
                column = 1;
            }
            else
                column++;
        }
        if (remaining.delete(byteOffset))
            positions.set(byteOffset, { line, column });
        if (remaining.size === 0)
            break;
    }
    return positions;
};
exports.positionsFor = positionsFor;
const irContractOffsets = (ir) => {
    if (ir === undefined)
        return [];
    if (!ir.ok)
        return ir.errorSpans?.flatMap(({ start, end }) => [start, end]) ?? [];
    const spans = [
        ...(ir.bindings ?? []).map(({ span }) => span),
        ...(ir.structs ?? []).map(({ span }) => span),
        ...(ir.entryPoints ?? []).map(({ span }) => span),
    ];
    return spans.flatMap(({ start, end }) => (end > start ? [start, end] : []));
};
exports.irContractOffsets = irContractOffsets;
const mapErrorSpans = (ir, positions) => !ir.ok ? (ir.errorSpans ?? []).map((span) => ({ span, start: positions.get(span.start), end: positions.get(span.end) })) : [];
exports.mapErrorSpans = mapErrorSpans;
const withSpanPositions = (item, positions, fallbackSpan) => {
    if (item.span.end > item.span.start)
        return { ...item, start: positions.get(item.span.start), end: positions.get(item.span.end) };
    if (fallbackSpan !== undefined && fallbackSpan[1] > fallbackSpan[0]) {
        return { ...item, start: positions.get(fallbackSpan[0]), end: positions.get(fallbackSpan[1]) };
    }
    return item;
};
const mapIrContracts = (ir, positions, syntaxByName) => {
    if (ir?.ok !== true)
        return {};
    return {
        ...(ir.bindings === undefined ? {} : { bindings: ir.bindings.map((item) => withSpanPositions(item, positions)) }),
        ...(ir.structs === undefined ? {} : { structs: ir.structs.map((item) => withSpanPositions(item, positions)) }),
        ...(ir.entryPoints === undefined ? {} : {
            entryPoints: ir.entryPoints.map((item) => withSpanPositions(item, positions, syntaxByName?.get(item.name)?.span)),
        }),
    };
};
exports.mapIrContracts = mapIrContracts;
