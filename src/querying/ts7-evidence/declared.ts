/** Purpose: Preserve the authored contract without implementation bodies or non-public members. */
import * as astNs from "typescript7/ast";
import type { Node } from "typescript7/ast";
import type { QuerySession } from "../ts7-session";
import type { DeclarationEvidence } from "../typescript-evidence";
import { nameNode } from "./declarations";

const {
  SyntaxKind, isClassLikeDeclaration, isClassStaticBlockDeclaration, isConstructorDeclaration,
  isFunctionLikeDeclaration, isMethodDeclaration, isPrivateIdentifier, isPropertyDeclaration,
  isSemicolonClassElement,
} = astNs;
const { PrivateKeyword, ProtectedKeyword, QuestionToken } = SyntaxKind;

export interface Rendered {
  readonly signature: string;
  readonly evidence: DeclarationEvidence["signatureEvidence"][number] & { readonly declaredSource?: string };
}

function sourceText(node: Node): string {
  const source = node.getSourceFile();
  const end = isFunctionLikeDeclaration(node) && node.body ? node.body.getStart(source) : node.end;
  return source.text.slice(node.getStart(source), end).trim();
}

export function unavailable(node: Node, session: QuerySession, detail: string): Rendered {
  const declaredSource = sourceText(node);
  return {
    signature: `[Signature unavailable; declared source only] ${declaredSource}`,
    evidence: { location: session.positionOf(node), declaredSource, basis: "compiler", status: "unavailable", detail },
  };
}

const isHidden = (node: Node): boolean => {
  const name = nameNode(node);
  return Boolean(name && isPrivateIdentifier(name) || node.getModifiers()?.some(({ kind }) =>
    kind === PrivateKeyword || kind === ProtectedKeyword));
};

function publicMember(member: Node, rendered: ReadonlyMap<Node, Rendered>): string | undefined {
  if (isHidden(member) || isClassStaticBlockDeclaration(member) || isSemicolonClassElement(member)) return undefined;
  if (isConstructorDeclaration(member)) {
    const parameters = member.parameters.filter((param) => !isHidden(param)).map((param) => param.getText());
    return `constructor(${parameters.join(", ")})`;
  }
  const text = rendered.get(member)?.signature;
  const name = nameNode(member);
  if (text && name) {
    const optional = (isPropertyDeclaration(member) || isMethodDeclaration(member)) &&
      member.postfixToken?.kind === QuestionToken;
    const head = member.getSourceFile().text.slice(member.getStart(), name.end);
    return `${head}${optional ? "?" : ""}: ${text}`;
  }
  if (isPropertyDeclaration(member) && member.initializer) {
    return member.getSourceFile().text.slice(member.getStart(), member.initializer.getStart()).replace(/\s*=\s*$/u, "");
  }
  return sourceText(member).replace(/\s*;$/u, "");
}

export function declaredSignature(node: Node, session: QuerySession, rendered: ReadonlyMap<Node, Rendered>): Rendered {
  const location = session.positionOf(node);
  let signature = sourceText(node);
  if (isClassLikeDeclaration(node)) {
    const header = node.getSourceFile().text.slice(node.getStart(), node.members.pos).replace(/\{\s*$/u, "").trim();
    const members = node.members.flatMap((member) => publicMember(member, rendered) ?? []);
    signature = members.length ? `${header} { ${members.join("; ")} }` : `${header} {}`;
    const missing = node.members.find((member) => !isHidden(member) &&
      rendered.get(member)?.evidence.status === "unavailable");
    if (missing) {
      return {
        signature,
        evidence: { location, basis: "declared", status: "unavailable", detail: `Unavailable member signature at ${missing.getStart()}.` },
      };
    }
  }
  return { signature, evidence: { location, basis: "declared", status: "available" } };
}
