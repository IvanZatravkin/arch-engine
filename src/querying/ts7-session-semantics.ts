/** Purpose: Batch semantic questions over one native checker, preserving input order and multiplicity. */
import { createScanner, SyntaxKind, type Node, type SourceFile } from "typescript7/ast";
import {
  NodeBuilderFlags, SymbolFlags, TypeFormatFlags,
  type APIRequestGenerator, type Diagnostic, type Signature, type Symbol as CompilerSymbol, type Type,
} from "typescript7/sync";

import type { Ts7Host } from "./ts7-host";
import type { handleResolver } from "./ts7-session-handles";
import {
  signatureParts, typeGroup, typeMembers, type SignatureParts, type SymbolLocation, type TypeGroup,
  type TypeLocation, type TypeMembers,
} from "./ts7-session-types";

export type {
  CompilerSymbol, Type as CompilerType, Signature as CompilerSignature, Diagnostic as CompilerDiagnostic,
  SignatureParts, SymbolLocation, TypeGroup, TypeLocation, TypeMembers,
};

type Batch<Input, Result> = (items: readonly Input[]) => readonly Result[];

// The native printer can split an empty tuple and each tuple wrapping it across lines.
// Only trim the inside edges of these bracket pairs, never literal text or comments.
export function compactEmptyTuples(text: string): string {
  if (!/\[[ \t]*[\r\n]/u.test(text)) return text;
  const scanner = createScanner(true, undefined, text);
  const templateBraces: boolean[] = [];
  const openings: number[] = [];
  const gaps: [number, number][] = [];
  let inner: { start: number; end: number } | undefined;
  for (let token = scanner.scan(); token !== SyntaxKind.EndOfFile; token = scanner.scan()) {
    const start = scanner.getTokenStart();
    if (token === SyntaxKind.PrivateIdentifier && scanner.getTokenEnd() === start) token = scanner.reScanHashToken();
    if (token === SyntaxKind.CloseBraceToken && templateBraces.pop()) token = scanner.reScanTemplateToken(false);
    if (token === SyntaxKind.OpenBraceToken) templateBraces.push(false);
    if (token === SyntaxKind.TemplateHead || token === SyntaxKind.TemplateMiddle) templateBraces.push(true);
    if (token === SyntaxKind.OpenBracketToken) openings.push(start);
    if (token !== SyntaxKind.CloseBracketToken) continue;
    const open = openings.pop();
    if (open === undefined) continue;
    if (inner && inner.start > open) {
      const prefix = text.slice(open + 1, inner.start);
      const suffix = text.slice(inner.end, start);
      if (!/^\s*(?:readonly\s+)?$/u.test(prefix) || suffix.trim()) continue;
      const leading = prefix.length - prefix.trimStart().length;
      if (/[\r\n]/u.test(prefix.slice(0, leading))) gaps.push([open + 1, open + 1 + leading]);
      if (/[\r\n]/u.test(suffix)) gaps.push([inner.end, start]);
    } else {
      if (text.slice(open + 1, start).trim()) continue;
      if (scanner.hasPrecedingLineBreak()) gaps.push([open + 1, start]);
    }
    inner = { start: open, end: scanner.getTokenEnd() };
  }
  let from = 0;
  let result = "";
  for (const [start, end] of gaps.sort(([a], [b]) => a - b)) {
    result += text.slice(from, start);
    from = end;
  }
  return result + text.slice(from);
}

export interface SemanticQueries {
  readonly symbols: Batch<Node, CompilerSymbol | undefined>;
  readonly aliases: Batch<CompilerSymbol, CompilerSymbol | undefined>;
  readonly roots: Batch<CompilerSymbol, readonly CompilerSymbol[]>;
  readonly shorthands: Batch<Node, CompilerSymbol | undefined>;
  readonly exportLocalTargets: Batch<Node, CompilerSymbol | undefined>;
  readonly moduleSymbols: Batch<SourceFile, CompilerSymbol | undefined>;
  readonly exportsOfModules: Batch<CompilerSymbol, readonly CompilerSymbol[]>;
  /** Each missing handle keeps its own slot. Only a genuine empty declaration list produces []. */
  readonly symbolDeclarations: Batch<CompilerSymbol, readonly (Node | undefined)[]>;
  readonly valueDeclarations: Batch<CompilerSymbol, Node | undefined>;
  readonly signatureDeclarations: Batch<Signature, Node | undefined>;
  readonly resolvedSignatures: Batch<Node, Signature | undefined>;
  readonly declarationSignatures: Batch<Node, Signature | undefined>;
  readonly types: Batch<Node, Type>;
  readonly typeGroups: Batch<Type, TypeGroup>;
  readonly typeMembers: Batch<Type, TypeMembers>;
  readonly signatureParts: Batch<Signature, SignatureParts>;
  readonly awaitedTypes: Batch<Type, Type | undefined>;
  readonly nonNullableTypes: Batch<Type, Type>;
  readonly symbolTypesAt: Batch<SymbolLocation, Type>;
  readonly formatTypeAt: Batch<TypeLocation, string>;
  readonly formatTypes: Batch<Node, string>;
  readonly formatSignatures: Batch<Node, string | undefined>;
  readonly diagnostics: Batch<SourceFile, readonly Diagnostic[]>;
  readonly assignable: Batch<readonly [Type, Type], boolean>;
}

// Each request can itself suspend on further requests (for instance a signature followed by its printer).
export const batched = <A, B>(host: Ts7Host, inputs: readonly A[], generate: (input: A) => APIRequestGenerator<B>): B[] => {
  const length = inputs.length;
  if (length === 0) return [];
  if (length === 1) return host.api.batch(generate(inputs[0]!));
  const output: B[] = [];
  for (let offset = 0; offset < length; offset += 512) {
    const generators = new Array<APIRequestGenerator<B>>(Math.min(512, length - offset));
    for (let i = 0; i < generators.length; i++) generators[i] = generate(inputs[offset + i]!);
    output.push(...host.api.batch(...generators));
  }
  return output;
};

export const semanticQueries = (
  current: () => Ts7Host, validate: (node: Node) => void, owned: WeakSet<object>,
  resolve: ReturnType<typeof handleResolver>,
): SemanticQueries => {
  const memo = <K extends object, V>(lookup: (host: Ts7Host, missing: K[]) => readonly V[]): Batch<K, V> => {
    const cache = new WeakMap<K, V>();
    return (inputs) => {
      const host = current();
      const length = inputs.length;
      if (length === 0) return [];
      if (length === 1) {
        const key = inputs[0]!;
        if (cache.has(key)) return [cache.get(key)!];
        const value = lookup(host, [key])[0]!;
        if (typeof value === "object" && value !== null) owned.add(value);
        cache.set(key, value);
        return [value];
      }
      const missing: K[] = [];
      let seen: Set<K> | undefined;
      for (let i = 0; i < length; i++) {
        const key = inputs[i]!;
        if (cache.has(key)) continue;
        if (missing.length === 1 && missing[0] !== key) seen = new Set([missing[0]!]);
        if (!seen) { if (missing.length === 0) missing.push(key); } else if (!seen.has(key)) { seen.add(key); missing.push(key); }
      }
      if (missing.length > 0) {
        const values = lookup(host, missing);
        for (let i = 0; i < missing.length; i++) {
          const value = values[i]!;
          if (typeof value === "object" && value !== null) owned.add(value);
          cache.set(missing[i]!, value);
        }
      }
      const output = new Array<V>(length);
      for (let i = 0; i < length; i++) output[i] = cache.get(inputs[i]!)!;
      return output;
    };
  };
  const check = (handle: object) => {
    if (!owned.has(handle)) throw new Error("Compiler handle belongs to a different query session.");
  };
  const nodes = <T>(generate: (host: Ts7Host, node: Node) => APIRequestGenerator<T>): Batch<Node, T> =>
    memo<Node, T>((host, missing) => {
      missing.forEach(validate);
      return batched(host, missing, (node) => generate(host, node));
    });
  const byHandle = <K extends object, T>(generate: (host: Ts7Host, handle: K) => APIRequestGenerator<T>): Batch<K, T> =>
    memo<K, T>((host, missing) => {
      missing.forEach(check);
      return batched(host, missing, (handle) => generate(host, handle));
    });
  const paired = <A extends object, B extends object, V>(
    checkSecond: (input: B) => void,
    generate: (host: Ts7Host, first: A, second: B) => APIRequestGenerator<V>,
  ): Batch<readonly [A, B], V> => {
    const pairs = new WeakMap<A, WeakMap<B, V>>();
    return (inputs) => {
      const host = current();
      const missing: (readonly [A, B])[] = [];
      const requested = new Map<A, Set<B>>();
      for (const [first, second] of inputs) {
        check(first);
        checkSecond(second);
        if (pairs.get(first)?.has(second) || requested.get(first)?.has(second)) continue;
        requested.set(first, (requested.get(first) ?? new Set<B>()).add(second));
        missing.push([first, second]);
      }
      const answers = batched(host, missing, ([first, second]) => generate(host, first, second));
      for (const [i, [first, second]] of missing.entries()) {
        pairs.set(first, (pairs.get(first) ?? new WeakMap<B, V>()).set(second, answers[i]));
      }
      return inputs.map(([first, second]) => pairs.get(first)!.get(second)!);
    };
  };
  let warmedSignatures = false;
  let warmedSymbols = false;
  // Resolve one item first so checker caches its well-known id before a batch duplicates the request.
  const batchedWarm = <K, V>(
    warmed: boolean, setWarmed: () => void, host: Ts7Host, missing: readonly K[], generate: (input: K) => APIRequestGenerator<V>,
  ): V[] => {
    if (warmed || missing.length <= 1) return batched(host, missing, generate);
    setWarmed();
    return batched(host, [missing[0]!], generate).concat(batched(host, missing.slice(1), generate));
  };
  const types = nodes(({ checker }, node) => checker.getTypeAtLocation.gen(node));
  const signatureGen = (host: Ts7Host, node: Node, fromDecl: boolean) => (function* () {
    const signature = fromDecl ? yield* host.checker.getSignatureFromDeclaration.gen(node) : yield* host.checker.getResolvedSignature.gen(node);
    return (yield* host.checker.isUnknownSignature.gen(signature)) ? undefined : signature;
  })();
  const declarationSignatures = memo<Node, Signature | undefined>((host, missing) => {
    missing.forEach(validate);
    return batchedWarm(warmedSignatures, () => { warmedSignatures = true; }, host, missing, (node) => signatureGen(host, node, true));
  });
  return {
    symbols: nodes(({ checker }, node) => checker.getSymbolAtLocation.gen(node)),
    shorthands: nodes(({ checker }, node) => checker.getShorthandAssignmentValueSymbol.gen(node)),
    exportLocalTargets: nodes(({ checker }, node) => checker.getExportSpecifierLocalTargetSymbol.gen(node)),
    moduleSymbols: memo<SourceFile, CompilerSymbol | undefined>((host, sources) => {
      sources.forEach(validate);
      return batched(host, sources, (source) => host.checker.getSymbolOfSourceFile.gen(source.fileName));
    }),
    exportsOfModules: byHandle(function* ({ checker }, symbol: CompilerSymbol) {
      const symbols = yield* checker.getExportsOfModule.gen(symbol);
      for (const item of symbols) owned.add(item);
      return symbols;
    }),
    symbolDeclarations: memo<CompilerSymbol, readonly (Node | undefined)[]>((_host, symbols) => {
      symbols.forEach(check);
      const answer = resolve(symbols.flatMap((symbol) => symbol.declarations));
      return symbols.map((symbol) => symbol.declarations.map(answer));
    }),
    valueDeclarations: memo<CompilerSymbol, Node | undefined>((_host, symbols) => {
      symbols.forEach(check);
      const handles = symbols.map((symbol) => symbol.valueDeclaration);
      return handles.map(resolve(handles.filter((handle) => handle !== undefined)));
    }),
    signatureDeclarations: memo<Signature, Node | undefined>((_host, signatures) => {
      signatures.forEach(check);
      const handles = signatures.map((signature) => signature.declaration);
      return handles.map(resolve(handles.filter((handle) => handle !== undefined)));
    }),
    aliases: memo<CompilerSymbol, CompilerSymbol | undefined>((host, missing) => {
      missing.forEach(check);
      const gen = (symbol: CompilerSymbol) => (function* () {
        if (!(symbol.flags & SymbolFlags.Alias)) return symbol;
        const target = yield* host.checker.getAliasedSymbol.gen(symbol);
        return (yield* host.checker.isUnknownSymbol.gen(target)) ? undefined : target;
      })();
      if (!warmedSymbols && missing.length > 1) {
        const i = missing.findIndex((symbol) => symbol.flags & SymbolFlags.Alias);
        if (i >= 0) {
          warmedSymbols = true;
          const [first] = batched(host, [missing[i]!], gen);
          const rest = batched(host, missing.filter((_, idx) => idx !== i), gen);
          rest.splice(i, 0, first);
          return rest;
        }
      }
      return batched(host, missing, gen);
    }),
    roots: byHandle(function* ({ checker }, symbol: CompilerSymbol) {
      const roots = yield* checker.getRootSymbols.gen(symbol);
      for (const root of roots) owned.add(root);
      return roots;
    }),
    resolvedSignatures: memo<Node, Signature | undefined>((host, missing) => {
      missing.forEach(validate);
      return batchedWarm(warmedSignatures, () => { warmedSignatures = true; }, host, missing, (node) => signatureGen(host, node, false));
    }),
    declarationSignatures,
    types,
    typeGroups: byHandle(({ checker }, type: Type) => typeGroup(checker, type, owned)),
    typeMembers: byHandle((_host, type: Type) => typeMembers(type, owned)),
    signatureParts: byHandle((_host, signature: Signature) => signatureParts(signature, owned)),
    awaitedTypes: byHandle(({ checker }, type: Type) => checker.getAwaitedType.gen(type)),
    nonNullableTypes: byHandle(({ checker }, type: Type) => checker.getNonNullableType.gen(type)),
    symbolTypesAt: paired(validate, function* ({ checker }, symbol: CompilerSymbol, node) {
      const type = yield* checker.getTypeOfSymbolAtLocation.gen(symbol, node);
      owned.add(type);
      return type;
    }),
    formatTypeAt: paired(validate, function* ({ checker }, type: Type, node) {
      let flags = TypeFormatFlags.NoTruncation | TypeFormatFlags.UseTypeOfFunction |
        TypeFormatFlags.UseFullyQualifiedType | TypeFormatFlags.WriteTypeArgumentsOfSignature;
      if (node.kind === SyntaxKind.TypeAliasDeclaration) flags |= TypeFormatFlags.InTypeAlias;
      return compactEmptyTuples(yield* checker.typeToString.gen(type, node, flags));
    }),
    formatTypes: memo<Node, string>((host, missing) => {
      const answers = types(missing);
      return batched(host, missing.map((node, i) => ({ node, type: answers[i]! })),
        ({ node, type }) => host.checker.typeToString.gen(type, node, TypeFormatFlags.NoTruncation)).map(compactEmptyTuples);
    }),
    formatSignatures: memo<Node, string | undefined>((host, missing) => {
      const answers = declarationSignatures(missing);
      return batched(host, missing.map((node, i) => ({ node, signature: answers[i] })), function* ({ node, signature }) {
        if (signature === undefined) return undefined;
        const rendered = yield* host.checker.signatureToSignatureDeclaration.gen(
          signature, SyntaxKind.FunctionType, node, NodeBuilderFlags.NoTruncation | NodeBuilderFlags.AllowEmptyTuple,
        );
        return rendered === undefined ? undefined : compactEmptyTuples(yield* host.api.printer.printNode.gen(rendered));
      });
    }),
    diagnostics: memo<SourceFile, readonly Diagnostic[]>((host, missing) => {
      missing.forEach(validate);
      return batched(host, missing, (source) => host.program.getSemanticDiagnostics.gen(source.fileName));
    }),
    assignable: paired<Type, Type, boolean>(check, ({ checker }, source, target) =>
      checker.isTypeAssignableTo.gen(source, target)),
  };
};
