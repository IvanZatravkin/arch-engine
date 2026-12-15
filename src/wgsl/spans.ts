/** Purpose: Map Naga byte ranges and shader syntax spans to authored WGSL positions. */
import type { WgslByteSpan, WgslIrResult, WgslSyntaxFunction } from "./bridge";
import type { WgslErrorSpanFact, WgslFileFact, WgslPosition } from "./facts";
import type { WgslIrSpan } from "./ir-contracts";

export const positionsFor = (source: string, requested: readonly number[]): ReadonlyMap<number, WgslPosition> => {
  const remaining = new Set(requested);
  const positions = new Map<number, WgslPosition>();
  let byteOffset = 0;
  let line = 1;
  let column = 1;
  if (remaining.delete(0)) positions.set(0, { line, column });
  if (remaining.size === 0) return positions;
  for (const character of source) {
    const firstCodeUnit = character.charCodeAt(0);
    byteOffset += character.length === 2 ? 4 : firstCodeUnit < 0x80 ? 1 : firstCodeUnit < 0x800 ? 2 : 3;
    for (let index = 0; index < character.length; index++) {
      if (character[index] === "\n") {
        line++;
        column = 1;
      } else column++;
    }
    if (remaining.delete(byteOffset)) positions.set(byteOffset, { line, column });
    if (remaining.size === 0) break;
  }
  return positions;
};

export const irContractOffsets = (ir: WgslIrResult | undefined): number[] => {
  if (ir === undefined) return [];
  if (!ir.ok) return ir.errorSpans?.flatMap(({ start, end }) => [start, end]) ?? [];
  const spans: readonly WgslIrSpan[] = [
    ...(ir.bindings ?? []).map(({ span }) => span),
    ...(ir.structs ?? []).map(({ span }) => span),
    ...(ir.entryPoints ?? []).map(({ span }) => span),
  ];
  return spans.flatMap(({ start, end }) => (end > start ? [start, end] : []));
};

export const mapErrorSpans = (ir: WgslIrResult, positions: ReadonlyMap<number, WgslPosition>): WgslErrorSpanFact[] =>
  !ir.ok ? (ir.errorSpans ?? []).map((span) => ({ span, start: positions.get(span.start), end: positions.get(span.end) })) : [];

const withSpanPositions = <T extends { readonly span: WgslIrSpan }>(
  item: T, positions: ReadonlyMap<number, WgslPosition>, fallbackSpan?: WgslByteSpan,
): T & { readonly start?: WgslPosition; readonly end?: WgslPosition } => {
  if (item.span.end > item.span.start) return { ...item, start: positions.get(item.span.start), end: positions.get(item.span.end) };
  if (fallbackSpan !== undefined && fallbackSpan[1] > fallbackSpan[0]) {
    return { ...item, start: positions.get(fallbackSpan[0]), end: positions.get(fallbackSpan[1]) };
  }
  return item;
};

export const mapIrContracts = (
  ir: WgslIrResult | undefined,
  positions: ReadonlyMap<number, WgslPosition>,
  syntaxByName?: ReadonlyMap<string, WgslSyntaxFunction>,
): Pick<WgslFileFact, "bindings" | "structs" | "entryPoints"> => {
  if (ir?.ok !== true) return {};
  return {
    ...(ir.bindings === undefined ? {} : { bindings: ir.bindings.map((item) => withSpanPositions(item, positions)) }),
    ...(ir.structs === undefined ? {} : { structs: ir.structs.map((item) => withSpanPositions(item, positions)) }),
    ...(ir.entryPoints === undefined ? {} : {
      entryPoints: ir.entryPoints.map((item) => withSpanPositions(item, positions, syntaxByName?.get(item.name)?.span)),
    }),
  };
};
