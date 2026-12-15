/** Purpose: Render compiler and declared signature evidence with recoverable fallbacks. */
import { ts } from "ts-morph";

import { printNode } from "./content-evidence";
import type { Span } from "./typescript-evidence";

export interface SignatureEvidence {
  readonly location: Span;
  readonly basis: "declared" | "compiler";
  readonly status: "available" | "unavailable";
  readonly detail?: string;
  readonly declaredSource?: string;
}

export interface RenderedSignature {
  readonly signature: string;
  readonly evidence: SignatureEvidence;
}

export interface CollectedSignatureEvidence {
  readonly signature: string | null;
  readonly signatureEvidence: SignatureEvidence;
}

export interface SignatureEvidenceOptions {
  readonly file?: string;
  readonly print?: (node: ts.Node, sourceFile?: ts.SourceFile) => unknown;
}

const locationOf = (node: ts.Node, file: string): Span => {
  const source = node.getSourceFile();
  const start = node.getStart(source);
  const end = node.getEnd();
  const first = source.getLineAndCharacterOfPosition(start);
  const last = source.getLineAndCharacterOfPosition(end);
  return {
    column: first.character + 1,
    end,
    endColumn: last.character + 1,
    endLine: last.line + 1,
    file,
    line: first.line + 1,
    start,
  };
};

const declaredSource = (node: ts.Node): string => {
  const source = node.getSourceFile();
  if (ts.isFunctionLike(node) && "body" in node && node.body) {
    return source.text.slice(node.getStart(source), node.body.getStart(source)).trimEnd();
  }
  return node.getText(source);
};

const unavailable = (node: ts.Node, file: string, detail: string): RenderedSignature => {
  const source = declaredSource(node);
  return {
    evidence: {
      basis: "compiler",
      declaredSource: source,
      detail,
      location: locationOf(node, file),
      status: "unavailable",
    },
    signature: `[Signature unavailable; declared source only] ${source}`,
  };
};

const recoverable = (error: unknown): error is RangeError => error instanceof RangeError;

const readText = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

const hasBody = (node: ts.Node): boolean => "body" in node && (node as ts.FunctionLikeDeclaration).body !== undefined;

/** An implementation shares its name with overload signatures, and its type covers the whole overload set. */
const isOverloadImplementation = (node: ts.SignatureDeclaration, checker: ts.TypeChecker): boolean => {
  if (!hasBody(node)) return false;
  const name = ts.getNameOfDeclaration(node);
  const symbol = name === undefined ? undefined : checker.getSymbolAtLocation(name);
  return symbol?.declarations?.some((declaration) => declaration !== node && ts.isFunctionLike(declaration) && !hasBody(declaration)) ?? false;
};

/** Function-type text for a signature the declaration printer cannot build, such as one mentioning `[]`. */
const functionTypeText = (node: ts.SignatureDeclaration, checker: ts.TypeChecker): string => {
  if (isOverloadImplementation(node, checker)) return "";
  return readText(checker.typeToString(checker.getTypeAtLocation(node), node, ts.TypeFormatFlags.NoTruncation));
};

const isNonPublicMember = (member: ts.ClassElement): boolean => {
  const name = ts.getNameOfDeclaration(member);
  return (
    (ts.getCombinedModifierFlags(member) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) !== 0 ||
    (name !== undefined && ts.isPrivateIdentifier(name))
  );
};

const stripTrailing = (text: string): string => text.replace(/\s*[=;]\s*$/, "").trim();

/** A member's modifiers and name, with `?` when optional; the type is appended after it. */
const memberHead = (member: ts.ClassElement, source: ts.SourceFile): string => {
  const name = ts.getNameOfDeclaration(member);
  const start = member.getStart(source);
  const optional = (ts.isMethodDeclaration(member) || ts.isPropertyDeclaration(member)) && member.questionToken !== undefined;
  return `${name === undefined ? "" : source.text.slice(start, name.getEnd())}${optional ? "?" : ""}`;
};

/**
 * One public member, without bodies or initializers; undefined when the member is not part of the contract.
 * With a checker, methods, accessors and properties carry their compiler type, so an inferred change is a contract change.
 */
const memberText = (member: ts.ClassElement, source: ts.SourceFile, checker?: ts.TypeChecker): string | undefined => {
  if (isNonPublicMember(member) || ts.isClassStaticBlockDeclaration(member)) return undefined;
  if (ts.isConstructorDeclaration(member)) {
    const parameters = member.parameters
      .filter((parameter) => (ts.getCombinedModifierFlags(parameter) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) === 0)
      .map((parameter) => parameter.getText(source));
    return `constructor(${parameters.join(", ")})`;
  }
  if (checker !== undefined && (ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member))) {
    return `${memberHead(member, source)}: ${renderSignature(member, checker, source.fileName).signature}`;
  }
  if (ts.isPropertyDeclaration(member)) {
    if (checker !== undefined) {
      const type = member.type?.getText(source) ?? checker.typeToString(checker.getTypeAtLocation(member), member, ts.TypeFormatFlags.NoTruncation);
      return `${memberHead(member, source)}: ${type}`;
    }
    const end = member.initializer === undefined ? member.end : member.initializer.getStart(source);
    return stripTrailing(source.text.slice(member.getStart(source), end)) || undefined;
  }
  return stripTrailing(declaredSource(member)) || undefined;
};

/** Class header plus its public members, so editing a private member does not change the contract. */
const classSignature = (node: ts.ClassLikeDeclaration, checker?: ts.TypeChecker): string => {
  const source = node.getSourceFile();
  const header = source.text.slice(node.getStart(source), node.members.pos).replace(/\{\s*$/, "").trim();
  const members = node.members.flatMap((member) => memberText(member, source, checker) ?? []);
  return members.length === 0 ? `${header} {}` : `${header} { ${members.join("; ")} }`;
};

/** Render one compiler signature, retaining its source declaration when the compiler cannot render it. */
export const renderSignature = (
  node: ts.SignatureDeclaration,
  checker: ts.TypeChecker,
  file: string,
  print: (target: ts.Node, sourceFile?: ts.SourceFile) => unknown = printNode,
): RenderedSignature => {
  const signature = checker.getSignatureFromDeclaration(node);
  if (signature === undefined) return unavailable(node, file, "Compiler returned no signature.");

  let detail: string | undefined;
  try {
    const declaration = checker.signatureToSignatureDeclaration(
      signature,
      ts.SyntaxKind.FunctionType,
      node,
      undefined,
    );
    if (declaration !== undefined) {
      const text = readText(print(declaration, node.getSourceFile()));
      if (text) {
        return {
          evidence: { basis: "compiler", location: locationOf(node, file), status: "available" },
          signature: text,
        };
      }
      detail = "Printer returned no signature.";
    } else {
      detail = "Compiler returned no signature declaration.";
      const functionType = functionTypeText(node, checker);
      if (functionType) {
        return {
          evidence: { basis: "compiler", location: locationOf(node, file), status: "available" },
          signature: functionType,
        };
      }
    }
  } catch (error) {
    if (!recoverable(error)) throw error;
    detail = `${error.name}: ${error.message}`;
  }

  try {
    const text = readText(checker.signatureToString(signature, node, ts.TypeFormatFlags.NoTruncation));
    if (text) {
      return {
        evidence: { basis: "compiler", location: locationOf(node, file), status: "available" },
        signature: text,
      };
    }
    detail = `${detail}; type formatter returned no signature`;
  } catch (error) {
    if (!recoverable(error)) throw error;
    detail = `${detail}; ${error.name}: ${error.message}`;
  }

  return unavailable(node, file, detail ?? "Compiler returned no signature.");
};

/**
 * Record source-authored declaration text; classes keep only their public members. Without a checker the text is
 * body-free source; with one, public members carry their inferred types.
 */
export const declaredSignature = (node: ts.Node, file: string, checker?: ts.TypeChecker): RenderedSignature => ({
  evidence: { basis: "declared", location: locationOf(node, file), status: "available" },
  signature: ts.isClassLike(node) ? classSignature(node, checker) : declaredSource(node),
});

/** Collect nullable export-safe signature and evidence while preserving declared source on unavailable. */
export const collectSignatureEvidence = (
  node: ts.Node,
  checker: ts.TypeChecker,
  fileOrOptions?: string | SignatureEvidenceOptions,
): CollectedSignatureEvidence => {
  const options = typeof fileOrOptions === "string" ? { file: fileOrOptions } : fileOrOptions;
  const file = options?.file ?? node.getSourceFile().fileName;
  const rendered = ts.isFunctionLike(node)
    ? renderSignature(node, checker, file, options?.print)
    : declaredSignature(node, file, checker);
  return {
    signature: rendered.evidence.status === "unavailable" ? null : rendered.signature,
    signatureEvidence: rendered.evidence,
  };
};
