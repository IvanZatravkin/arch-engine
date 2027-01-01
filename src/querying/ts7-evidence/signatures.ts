/** Purpose: Render each declaration once and reuse its full signature for aliases and barrel exports. */
import * as astNs from "typescript7/ast";
import type { Node } from "typescript7/ast";
import type { QuerySession } from "../ts7-session";
import { declaredSignature, unavailable, type Rendered } from "./declared";
import { functionValue } from "./declarations";
import { formatBatch, formatSignatureText, type Formatting } from "./format";

const {
  SyntaxKind, isArrowFunction, isBinaryExpression, isClassLikeDeclaration,
  isElementAccessExpression, isFunctionExpression, isIdentifier,
  isPropertyAccessExpression, isPropertyAssignment, isPropertySignatureDeclaration,
  isShorthandPropertyAssignment, isSignatureDeclaration, isVariableOrPropertyDeclaration,
} = astNs;
const { EqualsToken } = SyntaxKind;

interface SignatureFormatters {
  readonly print?: QuerySession["formatSignatures"];
  readonly format?: QuerySession["formatSignatures"];
}

function renderFunctions(session: QuerySession, functions: readonly Node[], formatters: SignatureFormatters) {
  // Lookup failures indicate broken checker state. Only printer failures can be isolated.
  session.declarationSignatures(functions);
  const results = formatBatch(functions, formatters.print ?? session.formatSignatures, "Printer returned no signature.");
  const missing = functions.filter((node) => "detail" in results.get(node)!);
  const fallback = formatBatch(missing, formatters.format ?? ((nodes) => formatSignatureText(session, nodes)),
    "Type formatter returned no signature.");
  for (const [node, second] of fallback) {
    const first = results.get(node)!;
    if ("text" in second) results.set(node, second);
    else if ("detail" in first) results.set(node, { detail: `${first.detail} ${second.detail}` });
  }
  return results;
}

function resultFor(node: Node, session: QuerySession, result: Formatting): Rendered {
  if ("detail" in result) return unavailable(node, session, result.detail);
  return { signature: result.text, evidence: { location: session.positionOf(node), basis: "compiler", status: "available" } };
}

export function renderSignatures(
  session: QuerySession, targets: readonly Node[], formatters: SignatureFormatters = {},
): ReadonlyMap<Node, Rendered> {
  const subjects = new Map<Node, Node>();
  const functions = new Set<Node>();
  const inferred: Node[] = [];
  const classes: Node[] = [];
  const rendered = new Map<Node, Rendered>();
  for (const node of new Set(targets)) {
    if (isClassLikeDeclaration(node)) {
      classes.push(node);
      continue;
    }
    const assigned = isPropertyAssignment(node) ? node.initializer :
      isBinaryExpression(node) && node.operatorToken.kind === EqualsToken ? node.right : undefined;
    const fn = assigned && (isArrowFunction(assigned) || isFunctionExpression(assigned))
      ? assigned : functionValue(node);
    if (fn || isSignatureDeclaration(node)) {
      subjects.set(node, fn ?? node);
      functions.add(fn ?? node);
    } else if (isVariableOrPropertyDeclaration(node) || isPropertySignatureDeclaration(node)) {
      if (node.type) rendered.set(node, declaredSignature(node.type, session, rendered));
      else inferred.push(node);
    } else if (assigned || isIdentifier(node) || isPropertyAccessExpression(node) ||
        isElementAccessExpression(node) || isShorthandPropertyAssignment(node)) {
      // A checker export can point at just a CommonJS spelling or write site.
      rendered.set(node, unavailable(node, session, "The export has no declaration signature."));
    } else {
      rendered.set(node, declaredSignature(node, session, rendered));
    }
  }
  session.types(inferred);
  const types = formatBatch(inferred, session.formatTypes, "Compiler returned no type signature.");
  for (const [node, result] of types) rendered.set(node, resultFor(node, session, result));
  const signatures = renderFunctions(session, [...functions], formatters);
  for (const [node, subject] of subjects) rendered.set(node, resultFor(subject, session, signatures.get(subject)!));
  for (const node of classes) rendered.set(node, declaredSignature(node, session, rendered));
  return rendered;
}
