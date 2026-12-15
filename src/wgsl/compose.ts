/** Purpose: Compose captured WGSL fragments and remap parser facts to authored shader bytes. */
import { globRegex } from "../core/source-globs";
import type { SnapshotFileSystem } from "../snapshot";
import type { WgslByteSpan, WgslIrResult, WgslParser, WgslParserResult, WgslSyntaxResult } from "./bridge";
import { positionsFor } from "./spans";
import { extractRustStringConst } from "./rust-const";

export type WgslPreambleSource =
  | string // Captured root-relative file path.
  | { readonly file: string; readonly rustConst?: string }
  | { readonly text: string };
export interface WgslComposeRule {
  /** Root-relative globs matched in rule order. */
  readonly shaders: readonly string[];
  /** Ordered required preamble pieces. */
  readonly preamble: readonly WgslPreambleSource[];
  /** Ordered preamble alternatives tried after the required preamble fails. */
  readonly fallbackPreambles?: readonly (readonly WgslPreambleSource[])[];
  /** Optional same-directory filenames, tried after preamble candidates. */
  readonly siblingFallback?: readonly string[];
}

type CompositionResult = WgslParserResult | { readonly compositionUnavailable: string };

type Piece = { readonly text: string };
type Candidate = { readonly text: string; readonly preambleBytes: number; readonly lines: number };
const snapshotPath = (value: string): string => value.replace(/\\/gu, "/").replace(/^(?:\.\/)+/u, "");

const uncapturedReason = (files: SnapshotFileSystem, file: string): string | undefined => {
  const entry = files.provenance.limits.find(({ path, kind }) => path === file ||
    (kind === "directory" && (file === path || file.startsWith(`${path}/`))));
  return entry === undefined ? undefined : `uncaptured (${entry.reason})`;
};

const resolvePiece = (files: SnapshotFileSystem, source: WgslPreambleSource): Piece | { readonly reason: string } => {
  if (typeof source === "object" && "text" in source) return { text: source.text };
  const entry = typeof source === "string" ? { file: source } : source;
  const file = snapshotPath(entry.file);
  const text = files.text(file);
  if (text === undefined) {
    const hidden = uncapturedReason(files, file);
    return { reason: `configured prelude ${file} is ${hidden ?? "absent from the captured snapshot"}` };
  }
  if (entry.rustConst === undefined) return { text };
  const extracted = extractRustStringConst(text, entry.rustConst);
  return "reason" in extracted
    ? { reason: `configured prelude ${file}::${entry.rustConst} is invalid: ${extracted.reason}` }
    : { text: extracted.text };
};

const buildCandidate = (files: SnapshotFileSystem, inputs: readonly WgslPreambleSource[], shader: string): Candidate | { readonly reason: string } => {
  const pieces: Piece[] = [];
  for (const input of inputs) {
    const piece = resolvePiece(files, input);
    if ("reason" in piece) return piece;
    pieces.push(piece);
  }
  const preamble = pieces.map(({ text }) => text.length === 0 || text.endsWith("\n") ? text : `${text}\n`).join("");
  const prefix = preamble.length === 0 ? "" : `${preamble}\n`;
  return { text: `${prefix}${shader}`, preambleBytes: new TextEncoder().encode(prefix).length, lines: (prefix.match(/\n/gu) ?? []).length };
};

const remapSpan = (span: { readonly start: number; readonly end: number }, offset: number, size: number) => ({
  start: Math.min(size, Math.max(0, span.start - offset)), end: Math.min(size, Math.max(0, span.end - offset)),
});
const remapPair = (span: WgslByteSpan, offset: number, size: number): WgslByteSpan => {
  const mapped = remapSpan({ start: span[0], end: span[1] }, offset, size);
  return [mapped.start, mapped.end];
};

const withoutComments = (source: string): string => {
  const chars = source.split("");
  let depth = 0;
  let line = false;
  for (let index = 0; index < source.length; index++) {
    if (line) {
      if (source[index] === "\n") line = false;
      else chars[index] = " ";
    } else if (depth > 0) {
      if (source.startsWith("/*", index)) { chars[index] = chars[index + 1] = " "; depth++; index++; }
      else if (source.startsWith("*/", index)) { chars[index] = chars[index + 1] = " "; depth--; index++; }
      else if (source[index] !== "\n") chars[index] = " ";
    } else if (source.startsWith("//", index)) { chars[index] = chars[index + 1] = " "; line = true; index++; }
    else if (source.startsWith("/*", index)) { chars[index] = chars[index + 1] = " "; depth = 1; index++; }
  }
  return chars.join("");
};

const localFunctionSpans = (source: string): ReadonlyMap<string, { readonly start: number; readonly end: number }> => {
  const result = new Map<string, { readonly start: number; readonly end: number }>();
  const encoder = new TextEncoder();
  const code = withoutComments(source);
  const pattern = /(?<![\p{XID_Continue}_])fn\s+([\p{XID_Start}_][\p{XID_Continue}_]*)\s*\(/gu;
  for (const match of code.matchAll(pattern)) {
    const open = code.indexOf("{", match.index + match[0].length);
    const closeHeader = code.indexOf(";", match.index + match[0].length);
    if (open < 0 || (closeHeader >= 0 && closeHeader < open)) continue;
    let depth = 1;
    let end = open + 1;
    while (end < source.length && depth > 0) {
      if (code[end] === "{") depth++;
      if (code[end] === "}") depth--;
      end++;
    }
    if (depth === 0) result.set(match[1]!, { start: encoder.encode(source.slice(0, match.index)).length, end: encoder.encode(source.slice(0, end)).length });
  }
  return result;
};

const remapDiagnostic = (message: string, lines: number): string => {
  const authorLine = (line: string): string => {
    const number = Number(line);
    return number <= lines ? line : String(number - lines).padStart(line.length, " ");
  };
  return message
    .replace(/^([ \t]*┌─ wgsl:)(\d+)(?=:\d+)/gmu, (_, prefix: string, line: string) => prefix + authorLine(line).trimStart())
    .replace(/^([ \t]*)(\d+)(?=[ \t]+│)/gmu, (_, prefix: string, line: string) => prefix + authorLine(line));
};

const remapIr = (ir: WgslIrResult, source: string, offset: number, lines: number): WgslIrResult => {
  const size = new TextEncoder().encode(source).length;
  if (!ir.ok) return { ...ir, error: remapDiagnostic(ir.error, lines),
    ...(ir.errorSpans === undefined ? {} : { errorSpans: ir.errorSpans.filter(({ end }) => end > offset)
      .map((span) => remapSpan(span, offset, size)) }) };
  const local = localFunctionSpans(source);
  const functions = ir.functions.filter((fn) => fn.span.end > offset || local.has(fn.name)).map((fn) => {
    const localSpan = fn.span.end <= offset ? local.get(fn.name) : undefined;
    const span = localSpan ?? remapSpan(fn.span, offset, size);
    return { ...fn, span, ...(localSpan === undefined ? {} : { locationDerived: false }),
      calls: fn.calls.map((call) => ({ ...call, span: remapSpan(call.span, offset, size) })) };
  });
  return { ...ir, functions,
    ...(ir.bindings === undefined ? {} : { bindings: ir.bindings.filter(({ span }) => span.end > offset).map((item) => ({ ...item, span: remapSpan(item.span, offset, size) })) }),
    ...(ir.structs === undefined ? {} : { structs: ir.structs.filter(({ span }) => span.end > offset).map((item) => ({ ...item, span: remapSpan(item.span, offset, size) })) }),
    ...(ir.entryPoints === undefined ? {} : { entryPoints: ir.entryPoints.filter(({ name, span }) => span.end > offset || local.has(name)).map((item) => ({
      ...item, span: item.span.end > offset ? remapSpan(item.span, offset, size) : local.get(item.name) ?? { start: 0, end: 0 },
    })) }),
  };
};

const remapSyntax = (syntax: WgslSyntaxResult, source: string, offset: number): WgslSyntaxResult => {
  if ("error" in syntax || "gap" in syntax) return syntax;
  const size = new TextEncoder().encode(source).length;
  return { ...syntax, functions: syntax.functions.filter(({ span }) => span[1] > offset).map((fn) => ({
    ...fn, span: remapPair(fn.span, offset, size),
    bindings: fn.bindings.filter(({ nameSpan }) => nameSpan[1] > offset).map((item) => ({ ...item, nameSpan: remapPair(item.nameSpan, offset, size) })),
    calls: fn.calls.filter(({ phrase }) => phrase[1] > offset).map((item) => ({ ...item,
      nameSpan: remapPair(item.nameSpan, offset, size), phrase: remapPair(item.phrase, offset, size) })),
  })) };
};

const remapResult = (result: WgslParserResult, source: string, candidate: Candidate): WgslParserResult => {
  if ("syntaxUnavailable" in result) return { ...result, ir: remapIr(result.ir, source, candidate.preambleBytes, candidate.lines) };
  return { syntax: remapSyntax(result.syntax, source, candidate.preambleBytes),
    ...(result.ir === undefined ? {} : { ir: remapIr(result.ir, source, candidate.preambleBytes, candidate.lines) }) };
};

const succeeded = (result: WgslParserResult): boolean => {
  if ("syntaxUnavailable" in result) return result.ir.ok;
  return !("error" in result.syntax) && !("gap" in result.syntax) && result.ir?.ok !== false;
};

const matchesRule = (file: string, rule: WgslComposeRule): boolean =>
  rule.shaders.some((glob) => globRegex(glob.replace(/\\/gu, "/")).test(file));

/** Applies the first matching data-only composition rule using only captured text. */
export const composeWgslFile = (files: SnapshotFileSystem, parser: WgslParser, rules: readonly WgslComposeRule[],
  file: string, source: string): CompositionResult => {
  const rule = rules.find((entry) => matchesRule(file, entry));
  if (rule === undefined) return parser.parse(source);
  let last: { readonly result: WgslParserResult; readonly candidate: Candidate } | undefined;
  const tryCandidate = (inputs: readonly WgslPreambleSource[]): CompositionResult | undefined => {
    const candidate = buildCandidate(files, inputs, source);
    if ("reason" in candidate) return { compositionUnavailable: candidate.reason };
    const result = parser.parse(candidate.text);
    if (succeeded(result)) return remapResult(result, source, candidate);
    last = { candidate, result };
    return undefined;
  };
  const primary = tryCandidate(rule.preamble);
  if (primary !== undefined) return primary;
  const fallbacks = rule.fallbackPreambles ?? [];
  for (const fallback of fallbacks) {
    const result = tryCandidate(fallback);
    if (result !== undefined) return result;
  }
  const directory = file.slice(0, Math.max(0, file.lastIndexOf("/") + 1));
  for (const name of rule.siblingFallback ?? []) {
    if (name === "" || name === "." || name === ".." || name.includes("/") || name.includes("\\")) {
      return { compositionUnavailable: `configured sibling ${name} is not a filename` };
    }
    const sibling = snapshotPath(`${directory}${name}`);
    if (sibling === file) continue;
    const hidden = uncapturedReason(files, sibling);
    if (hidden !== undefined) return { compositionUnavailable: `configured sibling ${sibling} is ${hidden}` };
    if (!files.fileExists(files.absolute(sibling))) continue;
    if (files.text(sibling) === undefined) return { compositionUnavailable: `configured sibling ${sibling} is not captured` };
    const siblingSource: WgslPreambleSource = { file: sibling };
    for (const preambles of [rule.preamble, ...fallbacks]) {
      const result = tryCandidate([...preambles, siblingSource]);
      if (result !== undefined) return result;
    }
  }
  return last === undefined ? parser.parse(source) : remapResult(last.result, source, last.candidate);
};

/** The compiler resolves item imports and inline paths. Import sites alone cannot identify the dependencies. */
export const composeWeslFile = (files: SnapshotFileSystem, parser: WgslParser, rules: readonly WgslComposeRule[],
  file: string, source: string, root: string | undefined, shaderPaths: ReadonlyMap<string, string>): CompositionResult => {
  if (!/\.wesl$/iu.test(file) || !parser.compileWesl) return composeWgslFile(files, parser, rules, file, source);
  const prefix = root ? `${root}/` : "";
  // Without a manifest, allow relative imports but keep package:: outside the snapshot.
  const modulePath = (path: string) => root === undefined ? `/@snapshot/${path}` : `/${path.slice(prefix.length)}`;
  const modules: [string, string][] = [];
  for (const [key, path] of shaderPaths) {
    if (!path.startsWith(prefix) || path === file) continue;
    if (key.endsWith(".wgsl") && shaderPaths.has(key.slice(0, -4) + "wesl")) continue;
    const text = files.text(path);
    if (text !== undefined) modules.push([modulePath(path), text]);
  }
  const main = file.startsWith(prefix) ? modulePath(file) : `/@outside/${file}`;
  modules.push([main, source]);
  const compiled = parser.compileWesl(main, modules);
  const syntaxUnavailable = "WESL lowering does not preserve authored call spans";
  if ("error" in compiled) return { syntaxUnavailable, ir: compiled };
  const parsed = composeWgslFile(files, parser, rules, file, compiled.source);
  if ("compositionUnavailable" in parsed) return parsed;
  const ir = parsed.ir;
  if (!ir) return { compositionUnavailable: "No Naga IR for compiled WESL" };
  if (!ir.ok) {
    const errorSpans = compiled.mapLabels(source, ir.errorSpans ?? []);
    const first = errorSpans[0]?.start;
    const position = first === undefined ? undefined : positionsFor(source, [first]).get(first);
    const message = ir.message ?? "Naga could not parse compiled WESL";
    const snippet = position ? `\n${file}:${position.line}:${position.column}\n${source.split("\n")[position.line - 1]}` : "";
    return { syntaxUnavailable, ir: { ...ir, error: `WESL compile error: ${message}${snippet}`, errorSpans } };
  }

  // Names in the main module are preserved by WESL. Expanded offsets and imported declarations
  // must never become source locations in the importing file.
  const authored = <T extends { readonly name: string | null }>(items: readonly T[]) =>
    items.flatMap((item) => {
      const span = item.name === null ? undefined : compiled.spans.get(item.name);
      return span ? [{ ...item, span: { start: span[0], end: span[1] } }] : [];
    });
  return { syntaxUnavailable, ir: {
    ...ir, functions: authored(ir.functions).map((fn) => ({ ...fn, locationDerived: false, calls: [] })),
    bindings: authored(ir.bindings ?? []), structs: authored(ir.structs ?? []), entryPoints: authored(ir.entryPoints ?? []),
  } };
};
