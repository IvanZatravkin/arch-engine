/** Purpose: Materialize lookup answers before either relation projection reads an occurrence. */
import * as astNs from "typescript7/ast";
import type { Node, SourceFile } from "typescript7/ast";
import {
  SignatureKind, isUnionType, type APIRequestGenerator, type NodeHandle, type Symbol as CompilerSymbol, type Type,
} from "typescript7/sync";
import { handlesForSession, hostForSession, registerSessionSymbols, type QuerySession } from "../ts7-session";
import { batched } from "../ts7-session-semantics";
import type { Index } from "./declarations";
import { accessRoot, type Site } from "./sites";

const { isElementAccessExpression, isShorthandPropertyAssignment } = astNs;

export interface Answers {
  readonly isLibrary: QuerySession["isLibrary"];
  readonly symbols: ReadonlyMap<Node, CompilerSymbol | undefined>;
  readonly targets: ReadonlyMap<Site, CompilerSymbol | undefined>;
  readonly aliases: ReadonlyMap<CompilerSymbol, CompilerSymbol | undefined>;
  readonly roots: ReadonlyMap<CompilerSymbol, readonly CompilerSymbol[]>;
  readonly selected: ReadonlyMap<Node, Node | undefined>;
  readonly alternatives: ReadonlyMap<Site, readonly Node[]>;
  readonly incomplete: ReadonlySet<Site>;
  readonly exports: ReadonlyMap<SourceFile, readonly CompilerSymbol[]>;
  readonly declarations: (symbol?: CompilerSymbol) => readonly Node[];
  readonly value: (symbol?: CompilerSymbol) => Node | undefined;
}

export function batch<K, V>(
  session: QuerySession, inputs: readonly K[], operation: (item: K) => APIRequestGenerator<V>,
): V[] {
  return batched(hostForSession(session), inputs, operation);
}

export function paired<K, V>(keys: readonly K[], values: readonly V[]): Map<K, V> {
  return new Map(keys.map((key, i) => [key, values[i]!]));
}

function exportTables(session: QuerySession, sources: readonly SourceFile[]) {
  const symbols = session.moduleSymbols(sources);
  const modules = symbols.filter((symbol) => symbol !== undefined);
  const tables = paired(modules, session.exportsOfModules(modules));
  return paired(sources, symbols.map((symbol) => symbol ? tables.get(symbol)! : []));
}

function propertySymbols(session: QuerySession, sites: readonly Site[]) {
  const { checker } = hostForSession(session);
  const keyed = sites.filter((site) => site.property !== undefined);
  const types = session.types(keyed.map((site) => site.property!.source));
  const queries = new Map<string, { type: Type; key: string }>();
  const ids = keyed.map((site, i) => {
    const type = types[i]!;
    const key = site.property!.key;
    const id = `${type.id}:${key}`;
    queries.set(id, { type, key });
    return id;
  });
  const results = batch(session, [...queries.values()], function* ({ type, key }) {
    const definite = yield* checker.getNonNullableType.gen(type);
    return yield* checker.getPropertyOfType.gen(definite, key);
  });
  const byId = paired([...queries.keys()], results);
  return paired(keyed, ids.map((id) => byId.get(id)));
}

// A selected overload only describes the checked invocation. A union of callable values can
// point at several implementations, including anonymous functions returned by a factory.
function signatureAlternatives(session: QuerySession, calls: readonly Site[]) {
  const { checker } = hostForSession(session);
  const types = session.types(calls.map((site) => site.operand));
  const queries = new Map<string, { type: Type; kind: SignatureKind }>();
  const keys = calls.map((site, i) => {
    const type = types[i]!;
    const kind = site.kind === "construct" ? SignatureKind.Construct : SignatureKind.Call;
    const key = `${type.id}:${kind}`;
    if (isUnionType(type) || isElementAccessExpression(site.operand)) queries.set(key, { type, kind });
    return key;
  });
  const results = batch(session, [...queries.values()], function* ({ type, kind }) {
    const branches = isUnionType(type) ? yield* type.getTypes.gen() : [type];
    const handles: (NodeHandle | undefined)[] = [];
    for (const branch of branches) {
      const signatures = yield* checker.getSignaturesOfType.gen(branch, kind);
      for (const signature of signatures) handles.push(signature.declaration);
    }
    return handles;
  });
  const byKey = paired([...queries.keys()], results);
  return paired(calls, keys.map((key) => byKey.get(key) ?? []));
}

export function querySites(session: QuerySession, index: Index, sites: readonly Site[]): Answers {
  const tables = exportTables(session, index.sources);
  const operands = [...new Set(sites.flatMap(({ operand }) => [operand, accessRoot(operand)]))];
  const shorthand = operands.filter(isShorthandPropertyAssignment);
  const ordinary = operands.filter((node) => !isShorthandPropertyAssignment(node));
  const symbols = paired(ordinary, session.symbols(ordinary));
  const values = session.shorthands(shorthand);
  for (const [i, node] of shorthand.entries()) symbols.set(node, values[i]);
  const properties = propertySymbols(session, sites);
  registerSessionSymbols(session, [...properties.values()]);
  const queried = [...new Set([...symbols.values(), ...properties.values(), ...[...tables.values()].flat()])]
    .filter((item): item is CompilerSymbol => item !== undefined);
  const aliases = paired(queried, session.aliases(queried));
  const targets = new Map<Site, CompilerSymbol | undefined>();
  for (const site of sites) {
    const raw = properties.get(site) ?? symbols.get(site.operand);
    targets.set(site, raw ? aliases.get(raw) : undefined);
  }
  const used = [...new Set(targets.values())].filter((item): item is CompilerSymbol => item !== undefined);
  const roots = paired(used, session.roots(used));
  const calls = sites.filter((site) => site.kind === "call" || site.kind === "construct");
  const nodes = calls.map((site) => site.node);
  const signatures = session.resolvedSignatures(nodes);
  const alternatives = signatureAlternatives(session, calls);
  const handles = new Set<NodeHandle>();
  const allSymbols = new Set([...queried, ...aliases.values(), ...[...roots.values()].flat()]);
  for (const symbol of allSymbols) {
    if (!symbol) continue;
    if (symbol.valueDeclaration) handles.add(symbol.valueDeclaration);
    for (const handle of symbol.declarations) handles.add(handle);
  }
  for (const signature of signatures) if (signature?.declaration) handles.add(signature.declaration);
  for (const group of alternatives.values()) for (const handle of group) if (handle) handles.add(handle);
  const resolve = handlesForSession(session)([...handles]);
  const partial = new Set<CompilerSymbol>();
  for (const symbol of allSymbols) {
    if (symbol && ((symbol.valueDeclaration && !resolve(symbol.valueDeclaration)) ||
      symbol.declarations.some((handle) => !resolve(handle)))) partial.add(symbol);
  }
  const incomplete = new Set<Site>();
  if (partial.size) {
    for (const site of sites) {
      const raw = properties.get(site) ?? symbols.get(site.operand);
      const target = targets.get(site);
      if ((raw && partial.has(raw)) || (target && (partial.has(target) ||
        roots.get(target)?.some((root) => partial.has(root))))) incomplete.add(site);
    }
  }
  const selected = paired(nodes, signatures.map((signature, i) => {
    const node = resolve(signature?.declaration);
    if (signature?.declaration && !node) incomplete.add(calls[i]);
    return node;
  }));
  const candidates = paired(calls, calls.map((site) => {
    const resolved = alternatives.get(site)!.map(resolve);
    if (resolved.includes(undefined)) incomplete.add(site);
    return [...new Set(resolved.filter((node) => node !== undefined))];
  }));
  return {
    isLibrary: session.isLibrary, symbols, targets, aliases, roots, exports: tables,
    selected, alternatives: candidates, incomplete,
    declarations: (symbol) => symbol?.declarations.flatMap((handle) => resolve(handle) ?? []) ?? [],
    value: (symbol) => resolve(symbol?.valueDeclaration),
  };
}
