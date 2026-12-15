import { describe, expect, it } from "@jest/globals";
import { Project, ts } from "ts-morph";

import { semanticFingerprint, semanticSyntax } from "./content-evidence";
import { collectSignatureEvidence, declaredSignature, renderSignature } from "./signature-evidence";

const parseFirstStatement = (file: string, text: string) => {
  const project = new Project({ useInMemoryFileSystem: true });
  const source = project.createSourceFile(file, text);
  const node = source.compilerNode.statements[0];
  if (!ts.isFunctionDeclaration(node)) throw new Error("Expected function declaration fixture.");
  return { checker: project.getTypeChecker().compilerObject, node };
};

describe("compiler and source signature evidence", () => {
  it("renders the compiler signature and preserves its source location", () => {
    const { checker, node } = parseFirstStatement("src/api.ts", "export function size(value: number) { return value; }");
    const result = renderSignature(node, checker, "src/api.ts");
    expect(result.signature).toBe("(value: number) => number");
    expect(result.evidence).toEqual({
      basis: "compiler",
      location: { file: "src/api.ts", line: 1, column: 1, endLine: 1, endColumn: 54, start: 0, end: 53 },
      status: "available",
    });

    const collected = collectSignatureEvidence(node, checker, "src/api.ts");
    expect(collected).toEqual({ signature: "(value: number) => number", signatureEvidence: result.evidence });
  });

  it("falls back from an absent signature declaration to compiler text", () => {
    const { checker, node } = parseFirstStatement("src/tuple.ts", "export function items(value: readonly []) { return value; }");
    const original = checker.signatureToSignatureDeclaration;
    checker.signatureToSignatureDeclaration = () => undefined;
    try {
      const result = renderSignature(node, checker, "src/tuple.ts");
      expect(result.signature).toBe("(value: readonly []) => readonly []");
      expect(result.evidence.status).toBe("available");
    } finally {
      checker.signatureToSignatureDeclaration = original;
    }
  });

  it("renders an empty-tuple signature as a function type", () => {
    const { checker, node } = parseFirstStatement("src/inferred.ts", "export function inferred() { const t: [] = []; return t; }");
    expect(renderSignature(node, checker, "src/inferred.ts").signature).toBe("() => []");
  });

  it("omits private and protected members and bodies from a class signature", () => {
    const project = new Project({ useInMemoryFileSystem: true });
    const classNode = (text: string) => {
      const node = project.createSourceFile("src/a.ts", text, { overwrite: true }).compilerNode.statements[0];
      if (!ts.isClassDeclaration(node)) throw new Error("Expected class declaration fixture.");
      return node;
    };
    const base = "export class A { private x = 1; protected y = 2; #z = 3; read(): number { return this.x; } }";
    const edited = "export class A { private x = 2; protected y = 4; #z = 5; read(): number { return this.x + 1; } }";
    const publicChange = "export class A { private x = 1; read(): string { return 'a'; } }";
    expect(declaredSignature(classNode(edited), "src/a.ts").signature).toBe(
      declaredSignature(classNode(base), "src/a.ts").signature,
    );
    expect(declaredSignature(classNode(base), "src/a.ts").signature).toBe("export class A { read(): number }");
    expect(declaredSignature(classNode(publicChange), "src/a.ts").signature).not.toBe(
      declaredSignature(classNode(base), "src/a.ts").signature,
    );
  });

  it("types public members with the checker: inferred return changes count, private edits do not", () => {
    const project = new Project({ useInMemoryFileSystem: true });
    const classSignatureOf = (text: string) => {
      const node = project.createSourceFile("src/a.ts", text, { overwrite: true }).compilerNode.statements[0];
      if (!ts.isClassDeclaration(node)) throw new Error("Expected class declaration fixture.");
      return declaredSignature(node, "src/a.ts", project.getTypeChecker().compilerObject).signature;
    };
    const base = classSignatureOf("export class A { private x = 1; run() { return 1; } }");
    expect(base).toBe("export class A { run: () => number }");
    expect(classSignatureOf("export class A { private x = 'a'; run() { return 1; } }")).toBe(base);
    expect(classSignatureOf("export class A { private x = 1; run() { return 'ok'; } }")).toBe(
      "export class A { run: () => string }",
    );
  });

  it("retains declared structure and reports only recoverable renderer failures", () => {
    const { checker, node } = parseFirstStatement("src/api.ts", "export function size(value: number) { return value; }");
    const originalDeclaration = checker.signatureToSignatureDeclaration;
    const originalText = checker.signatureToString;
    checker.signatureToSignatureDeclaration = () => {
      throw new RangeError("printer range");
    };
    checker.signatureToString = () => {
      throw new RangeError("formatter range");
    };
    try {
      const result = renderSignature(node, checker, "src/api.ts");
      expect(result.signature).toBe("[Signature unavailable; declared source only] export function size(value: number)");
      expect(result.evidence).toMatchObject({
        basis: "compiler",
        declaredSource: "export function size(value: number)",
        status: "unavailable",
      });
      expect(result.evidence.detail).toContain("printer range");
      expect(result.evidence.detail).toContain("formatter range");
    } finally {
      checker.signatureToSignatureDeclaration = originalDeclaration;
      checker.signatureToString = originalText;
    }

    const declared = declaredSignature(node, "src/api.ts");
    expect(declared.evidence).toMatchObject({ basis: "declared", status: "available" });
    expect(declared.signature).toBe("export function size(value: number)");
  });

  it("returns null signature and unavailable evidence when printer returns undefined or empty without throwing", () => {
    const { checker, node } = parseFirstStatement("src/f.ts", "export function f() { return 1; }");
    const originalToString = checker.signatureToString;
    checker.signatureToString = () => undefined as unknown as string;
    try {
      for (const emptyReturn of [undefined, ""]) {
        const collected = collectSignatureEvidence(node, checker, { print: () => emptyReturn });
        expect(collected.signature).toBeNull();
        expect(collected.signatureEvidence).toMatchObject({
          basis: "compiler",
          declaredSource: "export function f()",
          status: "unavailable",
        });
        expect(collected.signatureEvidence.detail).toContain("Printer returned no signature");
      }
    } finally {
      checker.signatureToString = originalToString;
    }

    const fallback = collectSignatureEvidence(node, checker, { print: () => undefined });
    expect(fallback).toMatchObject({
      signature: "(): number",
      signatureEvidence: { basis: "compiler", status: "available" },
    });
  });

  it("lets structural compiler errors escape", () => {
    const { checker, node } = parseFirstStatement("src/api.ts", "export function size(value: number) { return value; }");
    const original = checker.signatureToSignatureDeclaration;
    const failure = new TypeError("invalid compiler state");
    checker.signatureToSignatureDeclaration = () => {
      throw failure;
    };
    try {
      expect(() => renderSignature(node, checker, "src/api.ts")).toThrow(failure);
    } finally {
      checker.signatureToSignatureDeclaration = original;
    }
  });

  it("fingerprints tokens while ignoring comments and layout, retaining ASI and JSX distinctions", () => {
    expect(semanticFingerprint("const value=1; // first")).toBe(semanticFingerprint("const value = 1;\n/* second */"));
    expect(semanticFingerprint("const value=1\nconst next=2")).not.toBe(semanticFingerprint("const value=1; const next=2"));
    expect(semanticFingerprint("export function f(){return 1}")).not.toBe(
      semanticFingerprint("export function f(){return\n1}"),
    );
    expect(semanticSyntax("export function f(){return\n1}").statementEnds).toContain(26);
    expect(semanticFingerprint("const view = <X />", true)).not.toBe(semanticFingerprint("const view = <X></X>", true));
  });

  it("distinguishes regex literals, division after keyword properties, and zero-width hashes", () => {
    expect(semanticFingerprint("export const r = /###/;")).toBe(semanticFingerprint("export const r=/###/;"));
    expect(semanticFingerprint("export const r = /###/;")).not.toBe(semanticFingerprint("export const r = /##/;"));
    expect(semanticFingerprint("export function test(s: string) { if (s) /a b/.test(s); }")).not.toBe(
      semanticFingerprint("export function test(s: string) { if (s) /a  b/.test(s); }"),
    );
    expect(semanticFingerprint("export function test(o, a, b) { return o.return / a / b; }")).toBe(
      semanticFingerprint("export function test(o, a, b) { return o.return / a /* division */ / b; }"),
    );
    expect(semanticSyntax("export const r = /###/;").regexSpans).toEqual([[17, 22]]);
  });

  it("tracks template expressions, nested braces, and trailing formatting", () => {
    expect(semanticFingerprint("export const t = `${a + 1}`;")).not.toBe(
      semanticFingerprint("export const t = `${a + 2}`;"),
    );
    expect(semanticFingerprint("export const text = `result: ${/a/.test(input)}`;\nexport function read() { return 1; }"))
      .toBe(semanticFingerprint(
        "export const text = `result: ${/a/.test(input)}`;\n// note\nexport function read() { return 1; }",
      ));
    expect(semanticFingerprint("export const t = `${({ a: 1 }).a} tail`;\nconst x = 1;")).toBe(
      semanticFingerprint("export const t = `${({ a: 1 }).a} tail`;\n/* c */ const x = 1;"),
    );
  });
});
