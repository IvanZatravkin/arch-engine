/** Purpose: Lease a read-only TypeScript query session for the lifetime of synchronous collection. */
import * as ast from "typescript7/ast";
import type { Symbol as CompilerSymbol } from "typescript7/sync";

import type { QueryContext } from "./index";
import { collectSessionDeclarations } from "./review-evidence";
import { acquireTs7Host, type Ts7Host, type Ts7HostInput } from "./ts7-host";
import { handleResolver } from "./ts7-session-handles";
import { semanticQueries, type SemanticQueries } from "./ts7-session-semantics";
import type { CompilerNode, DeclRef, ModuleTarget, Source, Span } from "./typescript-evidence";

export interface QuerySession extends SemanticQueries {
  readonly ast: typeof ast;
  /** Captured paths selected by a valid tsconfig or jsconfig, in config order, before explicit roots or imports. */
  readonly configuredFiles: readonly string[];
  readonly syntacticDiagnostics: readonly string[];
  readonly sourceFor: (file: string) => Source | undefined;
  readonly relative: (path: string) => string | undefined;
  readonly pathOf: (source: Source) => string | undefined;
  readonly positionOf: (node: CompilerNode) => Span;
  readonly resolutionOf: (literal: CompilerNode) => ModuleTarget;
  readonly isLibrary: (source: Source) => boolean;
  readonly isDependency: (source: Source) => boolean;
  readonly dependencyPathOf: (source: Source) => string | undefined;
  readonly declarationAt: (node: unknown) => DeclRef | undefined;
}

interface SessionState {
  readonly host: Ts7Host;
  readonly owned: WeakSet<object>;
  readonly resolve: ReturnType<typeof handleResolver>;
  declarationAt?: QuerySession["declarationAt"];
}

const active = new WeakMap<QuerySession, SessionState>();

const stateFor = (session: QuerySession): SessionState => {
  const state = active.get(session);
  if (state === undefined) throw new Error("TypeScript query session is closed.");
  return state;
};

export const hostForSession = (session: QuerySession): Ts7Host => stateFor(session).host;

export const handlesForSession = (session: QuerySession) => stateFor(session).resolve;

export const registerSessionSymbols = (session: QuerySession, symbols: readonly (CompilerSymbol | undefined)[]): void => {
  const { owned } = stateFor(session);
  for (const symbol of symbols) if (symbol) owned.add(symbol);
};

export const bindSessionDeclarations = (session: QuerySession, resolver: QuerySession["declarationAt"]): void => {
  stateFor(session).declarationAt = resolver;
};

export const requireQuerySession = (context: QueryContext): QuerySession => {
  if (context.session === undefined) throw new Error("Typed fact query requires a configured TypeScript project.");
  stateFor(context.session);
  return context.session;
};

const sessionFor = (input: Ts7HostInput, host: Ts7Host): QuerySession => {
  const { files } = input;
  const owned = new WeakSet<object>();
  const paths = new WeakMap([...host.sources].map(([file, source]) => [source, file] as const));
  const current = (): Ts7Host => hostForSession(session);
  const relative = (file: string) => {
    current();
    return files.relative(file);
  };
  const sourceFor = (path: string): Source | undefined => {
    const file = relative(path);
    return file === undefined ? undefined : current().sources.get(file);
  };
  const isLibrary = (source: Source): boolean => {
    const host = current();
    // Different programs share pinned paths. The program retains its own materialized source.
    return host.isLibrary(source) && host.program.getSourceFile(source.fileName) === source;
  };
  const dependencyPathOf = (source: Source) => current().dependencyPathOf(source);
  const isDependency = (source: Source): boolean => dependencyPathOf(source) !== undefined;
  const validate = (node: CompilerNode): void => {
    current();
    const source = node.getSourceFile?.();
    if (!source || (!paths.has(source) && !isLibrary(source) && !isDependency(source))) {
      throw new Error("Compiler node belongs to a different query session.");
    }
  };
  const positionOf = (node: CompilerNode): Span => {
    validate(node);
    const source = node.getSourceFile();
    const file = paths.get(source) ?? dependencyPathOf(source) ?? source.fileName;
    const start = node.getStart(source);
    const end = node.getEnd();
    const first = source.getLineAndCharacterOfPosition(start);
    const last = source.getLineAndCharacterOfPosition(end);
    return {
      file, start, end, line: first.line + 1, column: first.character + 1,
      endLine: last.line + 1, endColumn: last.character + 1,
    };
  };
  const resolve = handleResolver(current, validate);
  const session: QuerySession = {
    ast, sourceFor, relative, positionOf,
    configuredFiles: host.configuredFiles,
    syntacticDiagnostics: Object.freeze([...host.syntacticDiagnostics]),
    pathOf: (source) => {
      current();
      return paths.get(source);
    },
    isLibrary, isDependency, dependencyPathOf,
    declarationAt: (node) => {
      const state = stateFor(session);
      state.declarationAt ??= collectSessionDeclarations(session, input.sourceModules
        .map(({ filePath }) => filePath)
        .filter((file) => sourceFor(file) !== undefined)
        .sort((a, b) => a.localeCompare(b)));
      return state.declarationAt(node);
    },
    resolutionOf: (literal) => {
      validate(literal);
      return current().resolutionOf(literal);
    },
    ...semanticQueries(current, validate, owned, resolve),
  };
  active.set(session, { host, owned, resolve });
  return Object.freeze(session);
};

export const acquireQuerySession = (input: Ts7HostInput) => {
  const lease = acquireTs7Host(input);
  try {
    const session = sessionFor(input, lease.host);
    return {
      session,
      close() {
        if (active.delete(session)) lease.close();
      },
    };
  } catch (error) {
    lease.close();
    throw error;
  }
};

export const withQuerySession = <T>(input: Ts7HostInput, run: (session: QuerySession) => T): T => {
  const lease = acquireQuerySession(input);
  try {
    const result = run(lease.session);
    if (typeof (result as { then?: unknown } | null)?.then === "function") {
      throw new Error("TypeScript query sessions require a synchronous callback.");
    }
    return result;
  } finally {
    lease.close();
  }
};
