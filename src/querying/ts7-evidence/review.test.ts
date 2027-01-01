import { describe, expect, it } from "@jest/globals";
import { openEngine, typescript } from "../../engine/open";
import { snapshotFromFiles } from "../../snapshot";
import { sourceTreeFactsKey, type ReviewSourceTree } from "../index";
import { compactEmptyTuples } from "../ts7-session-semantics";

function collect(files: Record<string, string>) {
  const engine = openEngine(snapshotFromFiles(files), { providers: [typescript({ mode: "review" })] });
  const tree: ReviewSourceTree = engine.facts(sourceTreeFactsKey)[0]!;
  const evidence = tree.typescriptEvidence;
  if (!evidence) throw new Error("Missing TypeScript review evidence.");
  return { tree, evidence };
}

describe("TypeScript review observations", () => {
  it("keeps invocation fingerprints stable while recording ASI within the caller", () => {
    const { evidence } = collect({
      "src/one.ts": "export function caller(){return f(1)}",
      "src/two.ts": "export function caller(){return f(1)+f(1)}",
      "src/split.ts": "export function caller(){return\nf(1)}",
    });
    const calls = evidence.symbolSites.filter(({ kind }) => kind === "call");
    expect(calls).toHaveLength(4);
    expect(new Set(calls.map(({ fingerprint }) => fingerprint)).size).toBe(1);
    const byFile = new Map(evidence.declarations.map(({ ref, fingerprint }) => [ref.file, fingerprint]));
    expect(byFile.get("src/split.ts")).not.toBe(byFile.get("src/one.ts"));
  });

  it("renders empty tuple results as full function types in both declarations and exports", () => {
    const { evidence } = collect({
      "src/tuples.ts": "export function inferred() { const empty: [] = []; return empty; }",
    });
    const fn = evidence.declarations.find(({ ref }) => ref.name === "inferred")!;
    expect(fn.signature).toBe("() => []");
    expect(evidence.modules[0]!.exports[0]?.signature).toBe(fn.signature);
  });

  it("compacts empty tuple tokens while preserving multiline template literal text", () => {
    const literal = "`[\n]${number}[\n]`";
    expect(compactEmptyTuples(`(x: readonly [\r\n  ], y: ${literal}) => [\n]`))
      .toBe(`(x: readonly [], y: ${literal}) => []`);
  });

  it("distinguishes module namespaces from unresolved exports without copying module source", () => {
    const { evidence } = collect({
      "src/impl.ts": "export const value = 1;",
      "src/index.ts": "export * as api from './impl';\nexport { missing } from './impl';",
    });
    const entries = evidence.modules.find(({ file }) => file === "src/index.ts")!.exports;
    const entry = entries.find(({ name }) => name === "api")!;
    expect(entry.signature).toBeNull();
    expect(entry.signatureEvidence).toEqual({
      location: entry.location, status: "unavailable", basis: "compiler",
      detail: "The module namespace has no single declaration signature.",
    });
    expect(entry.location).toMatchObject({ file: "src/index.ts", line: 1, start: 7 });
    const missing = entries.find(({ name }) => name === "missing")!;
    expect(missing.signature).toBeNull();
    expect(missing.signatureEvidence).toMatchObject({
      location: { file: "src/index.ts", line: 2 }, status: "unavailable",
      detail: "The checker could not resolve a declaration for this export.",
    });
  });

  it("keeps reachable aliased handlers when a dictionary annotation hides their implementations", () => {
    const source = [
      "import { named as renamed } from './impl';",
      "const first = renamed;",
      "const defaults = { first, excluded: (x: number) => x + 3 };",
      "const registry: Record<string, (x: number) => number> = { ...defaults, next: (x: number) => x + 1 };",
      "const table = registry;",
      "declare const key: 'first' | 'next';",
      "export const result = table[key](2);",
    ].join("\n");
    const { evidence } = collect({
      "src/impl.ts": "export function named(x: number) { return x; }",
      "src/app.ts": source,
    });
    const call = evidence.symbolSites.find(({ kind }) => kind === "call")!;
    expect(call.target).toBeUndefined();
    expect(call.candidates).toEqual(expect.arrayContaining([
      expect.objectContaining({ file: "src/impl.ts", start: 0 }),
      expect.objectContaining({ file: "src/app.ts", start: source.indexOf("(x: number) => x + 1") }),
    ]));
    expect(call.candidates?.map(({ start }) => start)).not.toContain(source.indexOf("(x: number) => x + 3"));
  });

  it("preserves both named and anonymous candidates without turning a selected signature into an edge", () => {
    const source = [
      "function named(x: number) { return x; }",
      "const registry = { first: named, second: (x: number) => x + 1 };",
      "declare const key: keyof typeof registry;",
      "export const answer = registry[key](1);",
    ].join("\n");
    const { tree, evidence } = collect({ "src/index.ts": source });
    const call = evidence.symbolSites.find(({ kind }) => kind === "call")!;
    expect(call.target).toBeUndefined();
    expect(call.reason).toMatch(/computed key/u);
    expect(call.selectedSignature).toBeDefined();
    expect(call.candidates?.map(({ start }) => start)).toEqual(expect.arrayContaining([0, source.indexOf("(x: number) =>")]));
    expect(tree.symbolRelations?.find(({ kind }) => kind === "call")).toMatchObject({ targetText: "registry[key]" });
  });

  it("retains each mixed-origin property read, including a literal that has no declaration id", () => {
    const source = [
      "interface Sheet { id: string }",
      "declare const sheet: Sheet;",
      "declare const flag: boolean;",
      "const site = flag ? sheet : { id: 1 };",
      "export const reads = [site.id, site.id];",
    ].join("\n");
    const { evidence } = collect({ "src/reads.ts": source });
    const reads = evidence.symbolSites.filter(({ operand }) => operand === "site.id");
    expect(reads).toHaveLength(2);
    expect(reads[0]!.span.start).not.toBe(reads[1]!.span.start);
    for (const read of reads) {
      expect(read.target).toBeUndefined();
      expect(read.reason).toBeDefined();
      expect(read.candidates?.map(({ start }) => start)).toContain(source.indexOf("id: 1"));
    }
  });

  it("preserves per-overload identity and the exporting site through barrels and Unicode", () => {
    const source = [
      "/* \u{1f310} */ export function read(x: string): string;",
      "export function read(x: number): number;",
      "export function read(x: string | number) { return x; }",
      "export { read as local };",
    ].join("\n");
    const { evidence } = collect({
      "src/impl.ts": source,
      "src/index.ts": "export { local as publicRead } from './impl';",
      "src/app.ts": "import { publicRead } from './index'; publicRead(1);",
    });
    const aliases = evidence.modules.find(({ file }) => file === "src/index.ts")!.exports;
    expect(aliases).toHaveLength(3);
    expect(aliases.map(({ target }) => target?.start)).toEqual([
      source.indexOf("export"), source.indexOf("export function read(x: number)"), source.indexOf("export function read(x: string |"),
    ]);
    for (const alias of aliases) {
      expect(alias.name).toBe("publicRead");
      expect(alias.location).toMatchObject({ file: "src/index.ts", start: 9 });
    }
    expect(evidence.symbolSites.find(({ kind }) => kind === "call")).toMatchObject({
      target: { file: "src/impl.ts", name: "read", start: source.indexOf("export function read(x: string |") },
      selectedSignature: { file: "src/impl.ts", line: 2 },
      route: { entryFile: "src/index.ts", implementationFile: "src/impl.ts", via: "reexport" },
    });
  });

  it("retains the last inferred field, excludes hidden members and keeps library origins separate from packages", () => {
    const fields = Array.from({ length: 80 }, (_, i) => `property${i}: ${i}`).join(",");
    const { evidence } = collect({
      "src/api.ts": [
        "import { missing } from '@example/uninstalled';",
        `export class API { private secret = 1; build() { return { ${fields} }; } }`,
        "missing(); [1, 2].slice(1);",
      ].join("\n"),
    });
    const cls = evidence.declarations.find(({ ref }) => ref.name === "API")!;
    expect(cls.signature).toContain("property79");
    expect(cls.signature).not.toContain("secret");
    expect(cls.signatureEvidence[0]?.status).toBe("available");
    expect(evidence.symbolSites.find(({ operand }) => operand === "missing")?.externalPackage).toBe("@example/uninstalled");
    const slice = evidence.symbolSites.find(({ operand }) => operand.endsWith(".slice"));
    expect(slice?.selectedSignature?.file).toContain("lib.");
    expect(slice?.externalPackage).toBeUndefined();
  });

  it("keeps JSX components, heritage and shadowed require in the same checked program", () => {
    const { evidence } = collect({
      "src/ui.tsx": [
        "class Base {}",
        "export class Widget extends Base {}",
        "export const view = () => <Widget />;",
        "export function use(require: (value: string) => string) { return require('./local'); }",
      ].join("\n"),
    });
    expect(evidence.declarations.filter(({ component }) => component).map(({ ref }) => ref.name)).toEqual(["Widget", "view"]);
    expect(evidence.symbolSites.find(({ kind }) => kind === "heritage")?.target?.name).toBe("Base");
    expect(evidence.symbolSites.find(({ operand }) => operand === "require")?.requireIsShadowed).toBe(true);
    expect(evidence.moduleSites).toHaveLength(0);
  });
});
