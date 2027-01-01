import { describe, expect, it } from "@jest/globals";
import * as ast from "typescript7/ast";

import { SnapshotFileSystem, snapshotFromFiles } from "../snapshot";
import { printNode, semanticFingerprint, semanticSyntax } from "./content-evidence";
import { contentIndex } from "./ts7-evidence/content";
import { declaredSignature } from "./ts7-evidence/declared";
import { collectIndex } from "./ts7-evidence/declarations";
import { collectDeclarations } from "./ts7-evidence/exports";
import { querySites } from "./ts7-evidence/semantics";
import { renderSignatures } from "./ts7-evidence/signatures";
import { withQuerySession, type QuerySession } from "./ts7-session";
import { compactEmptyTuples } from "./ts7-session-semantics";

function fixture<T>(text: string, run: (session: QuerySession, source: ast.SourceFile) => T, filePath = "src/api.ts"): T {
  return withQuerySession({
    files: new SnapshotFileSystem(snapshotFromFiles({ [filePath]: text })),
    sourceModules: [{ filePath, kind: "production" }], review: true, supportPaths: [], declarationPaths: [],
  }, (session) => run(session, session.sourceFor(filePath)!));
}

function collect(text: string, options?: Parameters<typeof renderSignatures>[2]) {
  return fixture(text, (session) => {
    const index = collectIndex(session, ["src/api.ts"]);
    const answers = querySites(session, index, []);
    const { declarations, modules } = collectDeclarations(
      session, index, answers, new Set(), contentIndex(index),
      (scope, nodes) => renderSignatures(scope, nodes, options),
    );
    return { declarations, entries: modules[0]!.exports };
  });
}

const size = "export function size(value: number) { return value; }";

describe("compiler and source signature evidence", () => {
  it("renders the compiler signature and preserves its source location", () => {
    const { declarations, entries } = collect(size);
    const expected = {
      basis: "compiler",
      location: { file: "src/api.ts", line: 1, column: 1, endLine: 1, endColumn: 54, start: 0, end: 53 },
      status: "available",
    };
    expect(declarations[0]!.signature).toBe("(value: number) => number");
    expect(declarations[0]!.signatureEvidence).toEqual([expected]);
    expect(entries[0]!.signature).toBe("(value: number) => number");
    expect(entries[0]!.signatureEvidence).toEqual(expected);
  });

  it("falls back from an absent signature declaration to compiler text", () => {
    const { entries } = collect("export function items(value: readonly []) { return value; }", {
      print: () => [undefined],
    });
    expect(entries[0]!.signature).toBe("(value: readonly []) => readonly []");
    expect(entries[0]!.signatureEvidence?.status).toBe("available");
  });

  it("renders empty and nested tuples without truncating the signature", () => {
    const { entries } = collect([
      "export function inferred() { const t: [] = []; return t; }",
      "export function nested(a: [readonly []]): [readonly []] { return a; }",
    ].join("\n"));
    expect(entries.find(({ name }) => name === "inferred")!.signature).toBe("() => []");
    expect(entries.find(({ name }) => name === "nested")!.signature).toBe("(a: [readonly []]) => [readonly []]");
  });

  it("compacts only nested empty tuples and preserves literal, comment and mixed tuple layout", () => {
    const literal = "`[\nreadonly []\n]${number}[\n]\n`";
    const other = "[\nstring, []\n] | [\n/* keep */ readonly []\n]";
    expect(compactEmptyTuples(`[\n[\r\n  readonly [\n]\r\n]\n] | ${literal} | ${other}`))
      .toBe(`[[readonly []]] | ${literal} | ${other}`);
  });

  it("keeps fallback overloads distinct from the implementation signature", () => {
    const { entries } = collect([
      "export function read(x: string): string;",
      "export function read(x: number): number;",
      "export function read(x: string | number) { return x; }",
    ].join("\n"), { print: (nodes) => nodes.map(() => undefined) });
    expect(entries.map(({ signature }) => signature)).toEqual([
      "(x: string) => string", "(x: number) => number", "(x: string | number) => string | number",
    ]);
  });

  it("omits private and protected members and bodies from a class signature", () => {
    const contract = (text: string) => fixture(text, (session, source) => {
      const node = source.statements[0]!;
      if (!ast.isClassDeclaration(node)) throw new Error("Expected class declaration fixture.");
      return declaredSignature(node, session, new Map()).signature;
    });
    const base = contract("export class A { private x = 1; protected y = 2; #z = 3; read(): number { return this.x; } }");
    expect(contract("export class A { private x = 2; protected y = 4; #z = 5; read(): number { return this.x + 1; } }")).toBe(base);
    expect(base).toBe("export class A { read(): number }");
    expect(contract("export class A { private x = 1; read(): string { return 'a'; } }")).not.toBe(base);
    expect(contract("export class A { value: number = 1; }")).toBe("export class A { value: number }");
  });

  it("types public members with the checker: inferred return changes count, private edits do not", () => {
    const classSignatureOf = (text: string) => collect(text).entries[0]!.signature;
    const base = classSignatureOf("export class A { private x = 1; run() { return 1; } }");
    expect(base).toBe("export class A { run: () => number }");
    expect(classSignatureOf("export class A { private x = 'a'; run() { return 1; } }")).toBe(base);
    expect(classSignatureOf("export class A { private x = 1; run() { return 'ok'; } }")).toBe(
      "export class A { run: () => string }",
    );
    expect(classSignatureOf("export class A { value?: number; }")).toBe("export class A { value?: number }");
  });

  it("retains declared structure and reports only recoverable renderer failures", () => {
    const { declarations, entries } = collect(size, {
      print: () => { throw new RangeError("printer range"); },
      format: () => { throw new RangeError("formatter range"); },
    });
    expect(declarations[0]!.signature).toBe("[Signature unavailable; declared source only] export function size(value: number)");
    expect(entries[0]!.signature).toBeNull();
    const evidence = declarations[0]!.signatureEvidence[0]!;
    expect(entries[0]!.signatureEvidence).toEqual(evidence);
    expect(evidence).toMatchObject({
      basis: "compiler", declaredSource: "export function size(value: number)", status: "unavailable",
    });
    expect(evidence.detail).toContain("printer range");
    expect(evidence.detail).toContain("formatter range");

    fixture(size, (session, source) => {
      const declared = declaredSignature(source.statements[0]!, session, new Map());
      expect(declared.evidence).toMatchObject({ basis: "declared", status: "available" });
      expect(declared.signature).toBe("export function size(value: number)");
    });
  });

  it("returns null signature and unavailable evidence when both formatters are empty", () => {
    const text = "export function f() { return 1; }";
    for (const empty of [undefined, ""]) {
      const { entries } = collect(text, { print: () => [empty], format: () => [undefined] });
      expect(entries[0]!.signature).toBeNull();
      const evidence = entries[0]!.signatureEvidence!;
      expect(evidence).toMatchObject({
        basis: "compiler", declaredSource: "export function f()", status: "unavailable",
      });
      expect(evidence.detail).toContain("Printer returned no signature");
      expect(evidence.detail).toContain("Type formatter returned no signature");
    }
    expect(collect(text, { print: () => [undefined] }).entries[0]).toMatchObject({
      signature: "() => number", signatureEvidence: { basis: "compiler", status: "available" },
    });
  });

  it("lets structural compiler errors escape", () => {
    const failure = new TypeError("invalid compiler state");
    expect(() => collect(size, { print: () => { throw failure; } })).toThrow(failure);
  });

  it("requires the owning live session to print a node", () => {
    const saved = fixture(size, (session, source) => {
      const node = source.statements[0]!;
      expect(printNode(session, node)).toContain("function size(value: number)");
      return { session, node };
    });
    expect(() => printNode(saved.session, saved.node)).toThrow("closed");
    fixture(size, (other) => expect(() => printNode(other, saved.node)).toThrow("different query session"));
  });

  it("preserves JSX text in the same positions for public, module and fragment fingerprints", () => {
    const fingerprints = (text: string) => fixture(text, (session, source) => {
      const index = collectIndex(session, ["src/view.tsx"]);
      const digest = contentIndex(index);
      const syntax = semanticSyntax(source);
      expect(semanticSyntax(source)).toBe(syntax);
      expect(digest(source)).toBe(semanticFingerprint(text, ast.LanguageVariant.JSX, syntax));
      expect(digest(source)).toBe(semanticFingerprint(text, true));
      return [digest(source), digest(source.statements[0]!)];
    }, "src/view.tsx");
    const base = fingerprints("export const view = <div> // one</div>;");
    const changed = fingerprints("export const view = <div> // two</div>;");
    expect(base[0]).not.toBe(changed[0]);
    expect(base[1]).not.toBe(changed[1]);
  });

  it("rescans bare hashes, nested template tails and regexes in the lexical fallback", () => {
    const hash = (text: string) => semanticFingerprint(text, false, null);
    expect(hash("const a = #")).not.toBe(hash("const a = ##"));
    expect(hash("class A { #id = 1 }")).not.toBe(hash("class A { #value = 1 }"));
    expect(hash("const r = /a b/")).not.toBe(hash("const r = /a  b/"));
    expect(hash("const s = `a${`b${{x:1}.x}`} tail`")).not.toBe(hash("const s = `a${`b${{x:1}.x}`}  tail`"));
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
