/** Purpose: Identify external symbol declarations without exposing the install layout. */
import path from "node:path";
import * as ast from "typescript7/ast";
import type { Node, SourceFile } from "typescript7/ast";

import { manifestAt } from "./ts7-resolution-targets";
import { hostForSession, type QuerySession } from "./ts7-session";

export function installedPath(session: QuerySession, source: SourceFile): string | undefined {
  const logical = session.dependencyPathOf(source) ?? session.pathOf(source);
  if (!logical) return undefined;
  const segments = logical.split("/");
  const index = segments.lastIndexOf("node_modules");
  return index === -1 ? undefined : segments.slice(index + 1).join("/");
}

// undefined is an internal source, null is external without a trustworthy package path.
export function externalPaths(session: QuerySession) {
  const { files, program } = hostForSession(session);
  const paths = new Map<SourceFile, string | null | undefined>();
  function classify(source: SourceFile) {
    if (session.isLibrary(source)) return `typescript/lib/${path.basename(source.fileName)}`;
    const installed = installedPath(session, source);
    if (installed) return installed;
    if (!program.isSourceFileFromExternalLibrary(source)) return undefined;
    const relative = session.pathOf(source);
    if (!relative) return null;
    for (let directory = path.posix.dirname(relative);; directory = path.posix.dirname(directory)) {
      const text = files.text(path.posix.join(directory, "package.json"));
      if (text !== undefined) {
        const name = manifestAt(text)?.name;
        return typeof name === "string" && name ? `${name}/${path.posix.relative(directory, relative)}` : null;
      }
      if (directory === ".") return null;
    }
  }

  return (node: Node, file: string) => {
    const source = node.getSourceFile();
    if (!paths.has(source)) paths.set(source, classify(source));
    const external = paths.get(source);
    if (external) return external;
    for (let current = node.parent; current && !ast.isSourceFile(current); current = current.parent) {
      if (!ast.isModuleDeclaration(current) || !ast.isStringLiteral(current.name)) continue;
      const name = current.name.text;
      if (!name.startsWith(".") && !path.isAbsolute(name)) return `${name}/${file}`;
    }
    return external;
  };
}
