/** Purpose: Resolve public consumer requests against the owning captured program. */
import path from "node:path";
import * as ast from "typescript7/ast";
import type { SnapshotFileSystem } from "../snapshot";
import { resolutionFailure } from "./module-specifiers";
import { hostForSession, type QuerySession } from "./ts7-session";
import { resolutionFor } from "./ts7-resolution-plan";

export { declaredPackageNames } from "./module-specifiers";

export const canonicalPath = (files: SnapshotFileSystem, value: string): string => files.realpath(path.resolve(value));

interface ConsumerResolutionInput {
  readonly session: QuerySession;
  readonly consumer: string;
  readonly specifier: ast.StringLiteralLikeNode | undefined;
  readonly files: SnapshotFileSystem;
}

const isModuleUsage = (literal: ast.StringLiteralLikeNode): boolean => {
  const parent = literal.parent;
  if (ast.isImportDeclaration(parent) || ast.isExportDeclaration(parent)) return parent.moduleSpecifier === literal;
  if (ast.isModuleDeclaration(parent)) return parent.name === literal;
  if (ast.isExternalModuleReference(parent)) return parent.expression === literal;
  if (ast.isLiteralTypeNode(parent)) return ast.isImportTypeNode(parent.parent);
  return ast.isCallExpression(parent) && parent.arguments[0] === literal &&
    (parent.expression.kind === ast.SyntaxKind.ImportKeyword ||
      (ast.isIdentifier(parent.expression) && parent.expression.text === "require"));
};

/** Resolve the actual usage. Only an unbound bare external has no path. */
export const resolveConsumerTarget = ({
  session, files, consumer, specifier,
}: ConsumerResolutionInput): string | undefined => {
  const host = hostForSession(session);
  if (host.files !== files) throw new Error("Module resolution requires the session's snapshot.");
  const file = files.relative(consumer);
  const source = file === undefined ? undefined : host.syntaxFor(file);
  if (!source || (specifier && specifier.getSourceFile() !== source)) {
    throw new Error(`Module specifier does not belong to the captured consumer: ${consumer}`);
  }
  if (!specifier || !ast.isStringLiteralLikeNode(specifier)) return resolutionFailure(consumer, undefined);
  if (!isModuleUsage(specifier)) throw new Error(`Expected a module usage in consumer: ${consumer}`);
  const target = resolutionFor(host, specifier);
  if (target.state === "local-missing" || target.state === "dynamic") return resolutionFailure(consumer, specifier.text);
  return target.file === undefined ? undefined : canonicalPath(files, files.absolute(target.file));
};
