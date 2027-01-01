/** Purpose: Preserve selected syntax outside the program without admitting those nodes to the checker. */
import type { ScriptKind } from "typescript7/ast";
import { API } from "typescript7/sync";

import { loadTs7Libraries } from "../snapshot/ts7-libraries";
import { closedFileSystem } from "./ts7-host-files";
import { hostForSession, type QuerySession } from "./ts7-session";
import type { CompilerNode, Source, Span } from "./typescript-evidence";

export const selectedSource = (session: QuerySession, file: string): Source => {
  const source = hostForSession(session).syntaxFor(file);
  if (!source) throw new Error(`Selected source is not loaded: ${file}`);
  return source;
};

export const isChecked = (session: QuerySession, source: Source): boolean =>
  session.pathOf(source) !== undefined;

export const syntaxPosition = (session: QuerySession, node: CompilerNode): Span => {
  const source = node.getSourceFile();
  if (isChecked(session, source)) return session.positionOf(node);
  const file = session.relative(source.fileName);
  if (file === undefined || hostForSession(session).syntaxFor(file) !== source) {
    throw new Error("Syntax belongs to a different query session.");
  }
  const start = node.getStart(source);
  const end = node.getEnd();
  const first = source.getLineAndCharacterOfPosition(start);
  const last = source.getLineAndCharacterOfPosition(end);
  return {
    file, start, end, line: first.line + 1, column: first.character + 1,
    endLine: last.line + 1, endColumn: last.character + 1,
  };
};

export const withSyntaxSource = <T>(text: string, scriptKind: ScriptKind, run: (source: Source) => T): T => {
  const api = new API({
    tsserverPath: loadTs7Libraries().executable, cwd: "/", fs: closedFileSystem(new Map()),
    useCaseSensitiveFileNames: true, runExternalCode: false,
  });
  try {
    const lease = api.createSourceFile("/input.ts", text, { scriptKind });
    try {
      const result = run(lease.sourceFile);
      if (typeof (result as { then?: unknown } | null)?.then === "function") {
        throw new Error("TypeScript syntax sources require a synchronous callback.");
      }
      return result;
    } finally {
      lease.dispose();
    }
  } finally {
    api.close();
  }
};
