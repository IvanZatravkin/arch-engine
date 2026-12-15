import { describe, expect, it } from "@jest/globals";
import fs from "node:fs";

import { openEngine } from "../engine";
import { createSnapshot, SnapshotFileSystem } from "../snapshot";
import { wgsl } from "./provider";
import { createNagaOnlyWgslParser } from "./bridge";
import type { WgslByteSpan, WgslParser, WgslParserResult, WgslSyntaxFunction } from "./bridge";

const source = `// 🧭
enable f16;
alias V = vec2<f16>;
fn helper(value: f32) -> f32 { let folded = max(1.0, 2.0); return max(value, 2.0) + folded; }
@compute @workgroup_size(1)
fn main() { let value = helper(V(1.0h, 2.0h).x); }
`;

const byteSpan = (text: string, start: number, end: number): WgslByteSpan => [
  new TextEncoder().encode(text.slice(0, start)).length,
  new TextEncoder().encode(text.slice(0, end)).length,
];

const spanOf = (text: string, value: string, from = 0): WgslByteSpan => {
  const start = text.indexOf(value, from);
  if (start < 0) throw new Error(`Fixture is missing ${value}`);
  return byteSpan(text, start, start + value.length);
};

const syntaxFunction = (
  text: string,
  name: string,
  startToken: string,
  body: string,
  stages: readonly string[],
  calls: WgslSyntaxFunction["calls"],
  bindings: WgslSyntaxFunction["bindings"] = [],
): WgslSyntaxFunction => {
  const start = text.indexOf(startToken);
  const end = text.indexOf(body, start) + body.length;
  return { name, stages, span: byteSpan(text, start, end), calls, bindings };
};

const pairedParser: WgslParser = {
  key: "synthetic-syntax-plus-naga-30.0.2",
  parse(text): WgslParserResult {
    if (text.includes("import package::")) return { syntax: { gap: "unsupported-composition", family: "wesl-import", count: 1 } };
    if (text === "bad") return { syntax: { error: "expected a declaration" } };
    if (text === "") return { syntax: { functions: [], aliases: [], types: [] }, ir: { ok: true, version: "30.0.2", functions: [] } };
    if (text === "fn helper() {}") {
      const func = syntaxFunction(text, "helper", "fn helper", text, [], []);
      return {
        syntax: { functions: [func], aliases: [], types: [] },
        ir: { ok: true, version: "30.0.2", functions: [{
          span: { start: 0, end: new TextEncoder().encode(text).length }, stage: null, locationDerived: false,
          name: "helper", isTrivial: true, canonicalForm: "naga-ir:helper", canonicalKind: "naga-ir",
          canonicalVersion: "30.0.2", canonicalCertainty: "structural (IR)", calls: [],
        }] },
      };
    }
    const helperBody = "fn helper(value: f32) -> f32 { let folded = max(1.0, 2.0); return max(value, 2.0) + folded; }";
    const entryBody = "fn main() { let value = helper(V(1.0h, 2.0h).x); }";
    const firstMax = "max(1.0, 2.0)";
    const secondMax = "max(value, 2.0)";
    const helperCalls = [firstMax, secondMax].map((call, index) => {
      const phrase = spanOf(text, call, index === 0 ? 0 : text.indexOf(firstMax) + firstMax.length);
      const calleeOffset = index === 0 ? 0 : text.indexOf(secondMax);
      return { name: "max", shape: "expression" as const, phrase, nameSpan: spanOf(text, "max", calleeOffset) };
    });
    const mainCalls = ["helper(V(1.0h, 2.0h).x)", "V(1.0h, 2.0h)"].map((call) => {
      const phrase = spanOf(text, call);
      const name = call.startsWith("helper") ? "helper" : "V";
      return { name, shape: "expression" as const, phrase, nameSpan: spanOf(text, name, text.indexOf(call)) };
    });
    const stageStart = text.indexOf("@compute");
    const mainStart = text.indexOf("fn main", stageStart);
    const funcs = [
      syntaxFunction(text, "helper", "fn helper", helperBody, [], helperCalls, [
        { kind: "parameter", name: "value", nameSpan: spanOf(text, "value", text.indexOf("fn helper")) },
        { kind: "local", name: "folded", nameSpan: spanOf(text, "folded", text.indexOf("let folded")) },
      ]),
      {
        ...syntaxFunction(text, "main", "@compute", entryBody, ["compute"], mainCalls, [{
          kind: "local", name: "value", nameSpan: spanOf(text, "value", text.indexOf("let value")),
        }]),
        span: byteSpan(text, stageStart, mainStart + entryBody.length),
      },
    ];
    return {
      syntax: { functions: funcs, aliases: ["V"], types: ["V"] },
      ir: {
        ok: true,
        version: "30.0.2",
        functions: funcs.map((func) => ({
          name: func.name, span: { start: func.span[0], end: func.span[1] },
          stage: func.stages[0] === "compute" ? "compute" : null, isTrivial: false, locationDerived: false,
          canonicalForm: `naga-ir:${func.name}`, canonicalKind: "naga-ir" as const,
          canonicalVersion: "30.0.2" as const, canonicalCertainty: "structural (IR)" as const,
          calls: func.name === "main" ? [{
            callee: "helper", target: "helper", callKind: "user" as const,
            span: { start: mainCalls[0].phrase[0], end: mainCalls[0].phrase[1] },
          }] : [],
        })),
      },
    };
  },
};

const engineFor = (inputs: Readonly<Record<string, string>>, parser = pairedParser) => openEngine(
  createSnapshot({ files: inputs, label: "WGSL captured fixture", source: "memory" }),
  { cache: false, providers: [wgsl({ parser })] },
);

describe("WGSL provider", () => {
  it("keys the configured parser and reports its scoped captured universe", () => {
    const snapshot = createSnapshot({ files: {
      "shaders/main.wgsl": "",
      "shaders/generated/hidden.wgsl": "",
      "other/main.wgsl": "",
    }, label: "WGSL selection", source: "memory" });
    const provider = wgsl({ parser: pairedParser, globs: ["shaders/**/*.wgsl"], excludedDirectories: ["shaders/generated"] });
    expect(provider.sources(new SnapshotFileSystem(snapshot))).toEqual(["shaders/main.wgsl"]);
    expect([provider.sourceGlobs, provider.excludedDirectories]).toEqual([
      ["shaders/**/*.wgsl"], ["shaders/generated"],
    ]);
    expect(provider.configKey).not.toBe(wgsl({ parser: pairedParser }).configKey);
    expect(provider.configKey).not.toBe(wgsl({ parser: pairedParser, parserKey: "another-parser" }).configKey);
    expect(provider.configKey).toContain("\"factsVersion\":7");
  });

  it("keeps a mismatched Naga artifact version out of canonical queries", () => {
    const nagaWasm = fs.readFileSync(`${__dirname}/naga_bridge.wasm`);
    const wrongVersion = Uint8Array.from(nagaWasm);
    const version = new TextEncoder().encode("30.0.2");
    let replaced = 0;
    for (let index = 0; index <= wrongVersion.length - version.length; index++) {
      if (version.every((byte, offset) => wrongVersion[index + offset] === byte)) {
        wrongVersion.set(new TextEncoder().encode("29.0.2"), index);
        replaced++;
        index += version.length - 1;
      }
    }
    expect(replaced).toBeGreaterThan(0);
    const parser = createNagaOnlyWgslParser(wrongVersion, "wrong-naga-version-control");
    const engine = engineFor({ "shaders/version.wgsl": "fn ordinary() {}" }, parser);
    const canonical = engine.query().files("shaders/version.wgsl").declarations().where({
      attrs: { canonicalKind: "naga-ir", canonicalVersion: "30.0.2" },
    });
    expect(canonical.expect(0).ok).toBe(false);
  });

  it("preserves folded authored calls and exact entry ranges while labelling Naga IR separately", () => {
    const engine = engineFor({ "shaders/paired.wgsl": source });
    const calls = engine.query().files("shaders/paired.wgsl").sites({ kind: "call" }).all();
    const folded = calls.items.filter(({ text }) => text === "max");
    expect(folded).toHaveLength(2);
    expect(folded.map(({ location }) => location.line)).toEqual([4, 4]);
    expect(folded.map(({ location }) => location.column)).toEqual([
      source.split("\n")[3].indexOf("max(1.0, 2.0)") + 1,
      source.split("\n")[3].indexOf("max(value, 2.0)") + 1,
    ]);
    const target = engine.query().files("shaders/paired.wgsl").sites({ kind: "call", target: { name: "helper" } }).targets().all();
    expect(target.items.map(({ name }) => name)).toEqual(["helper"]);
    const entry = engine.query().files("shaders/paired.wgsl").declarations({ name: "main" }).one();
    expect(entry.location).toMatchObject({ file: "shaders/paired.wgsl", line: 5, column: 1 });
    expect(entry.attrs?.stage).toBe("compute");

    const ir = engine.query().files("shaders/paired.wgsl").declarations().where({
      attrs: { canonicalKind: "naga-ir", canonicalVersion: "30.0.2" },
    });
    expect(ir.expect(2).ok).toBe(true);
    const syntaxCanonical = engine.query().files("shaders/paired.wgsl").declarations().where({
      attrs: { canonicalForm: "syntax-wgsl-v1" },
    });
    expect(syntaxCanonical.expect(0).ok).toBe(false);
    expect(engine.fromJSON(syntaxCanonical.toJSON()).expect(0).ok).toBe(false);
    expect(engine.fromJSON(engine.query().files("shaders/paired.wgsl").sites({ kind: "call" }).toJSON()).all().items)
      .toEqual(calls.items);
  });

  it("resolves WESL imports when a package root is configured while keeping unlowered calls and missing roots fail-closed", () => {
    const missingRoot = engineFor({
      "shaders/imported.wgsl": "import package::helper; fn caller() { helper(); }",
      "shaders/helper.wgsl": "fn helper() {}",
    });
    const declQuery = missingRoot.query().files("shaders/imported.wgsl").declarations({ name: "helper" });
    const declResult = declQuery.expect(0);
    expect(declResult.ok).toBe(false);
    expect(declResult.limits.some(({ detail }) => detail.includes("no WESL resolution"))).toBe(true);
    expect(missingRoot.fromJSON(declQuery.toJSON()).expect(0).ok).toBe(false);
    expect(missingRoot.query().files("shaders/imported.wgsl").sites({ kind: "call", target: { name: "helper" } }).targets().all().items)
      .toEqual([]);

    const missingImport = missingRoot.query().files("shaders/imported.wgsl").sites({ kind: "import" }).imports().expect(0);
    expect(missingImport.ok).toBe(false);
    expect(missingImport.limits.some(({ kind }) => kind === "unresolved-import")).toBe(true);

    const resolved = engineFor({
      "wesl.toml": "root = \"shaders\"\n",
      "shaders/imported.wgsl": "import package::helper; fn caller() { helper(); }",
      "shaders/helper.wgsl": "fn helper() {}",
    });
    const imported = resolved.query().files("shaders/imported.wgsl").sites({ kind: "import" }).imports();
    expect([imported.expect(1).ok, imported.expect(1).limits]).toEqual([true, []]);
    expect(imported.one().location.file).toBe("shaders/helper.wgsl");
    expect(resolved.query().files("shaders/imported.wgsl").declarations({ name: "helper" }).expect(0).ok).toBe(false);
  });

  it("labels Naga IR by version and keeps authored calls, derived entry spans, and syntax canonical forms unknown", () => {
    const parser = createNagaOnlyWgslParser(
      fs.readFileSync(`${__dirname}/naga_bridge.wasm`), "naga-only-30.0.2",
    );
    const engine = engineFor({ "shaders/naga-only.wgsl": "fn caller() { let value = max(1.0, 2.0); }" }, parser);
    const declarations = engine.query().files("shaders/naga-only.wgsl").declarations();
    expect(declarations.expect(1).ok).toBe(true);
    expect(engine.fromJSON(declarations.toJSON()).expect(1).ok).toBe(true);
    const canonicalIr = declarations.where({ attrs: { canonicalKind: "naga-ir", canonicalVersion: "30.0.2" } });
    expect(canonicalIr.expect(1).ok).toBe(true);
    expect(canonicalIr.one().attrs).toMatchObject({ canonicalCertainty: "structural (IR)", canonicalVersion: "30.0.2" });
    const calls = engine.query().files("shaders/naga-only.wgsl").sites({ kind: "call" });
    expect(calls.expect(0).ok).toBe(false);
    expect(engine.fromJSON(calls.toJSON()).expect(0).ok).toBe(false);
    const syntaxCanonical = declarations.where({ attrs: { canonicalForm: "syntax-wgsl-v1" } });
    expect(syntaxCanonical.expect(0).ok).toBe(false);
    expect(engine.fromJSON(syntaxCanonical.toJSON()).expect(0).ok).toBe(false);
    const derivedEntry = engineFor({ "shaders/entry.wgsl": "@compute @workgroup_size(1) fn main() {}" }, parser)
      .query().files("shaders/entry.wgsl").declarations({ name: "main" });
    expect(derivedEntry.expect(0).ok).toBe(false);
    expect(derivedEntry.expect(0).limits.some(({ kind }) => kind === "not-collected")).toBe(true);
    const empty = engineFor({ "shaders/empty.wgsl": "" }, parser)
      .query().files("shaders/empty.wgsl").declarations().expect(0);
    expect(empty.ok).toBe(true);
  });

  it("preserves unresolved call operands as unknown instead of a false zero", () => {
    const unresolved: WgslParser = {
      ...pairedParser,
      parse: (text) => text.includes("missing()")
        ? {
          syntax: {
            aliases: [], types: [],
            functions: [{
              name: "caller", stages: [], span: spanOf(text, "fn caller() { missing(); }"), bindings: [],
              calls: [{ name: "missing", shape: "statement", phrase: spanOf(text, "missing()"), nameSpan: spanOf(text, "missing") }],
            }],
          },
          ir: { ok: false, version: "30.0.2", error: "unresolved call" },
        }
        : pairedParser.parse(text),
    };
    const engine = engineFor({ "shaders/unresolved.wgsl": "fn caller() { missing(); }" }, unresolved);
    const query = engine.query().files("shaders/unresolved.wgsl").sites({ kind: "call", target: { name: "missing" } });
    expect(engine.query().files("shaders/unresolved.wgsl").sites({ kind: "call" }).expect(1).ok).toBe(true);
    expect(query.expect(0).ok).toBe(false);
    expect(engine.fromJSON(query.toJSON()).expect(0).ok).toBe(false);
  });

  it("keeps malformed syntax unknown while valid empty source proves zero", () => {
    const brokenEngine = engineFor({ "shaders/broken.wgsl": "bad" });
    const broken = brokenEngine.query().files("shaders/broken.wgsl").declarations().expect(0);
    const brokenJson = brokenEngine.query().files("shaders/broken.wgsl").declarations();
    expect(broken.ok).toBe(false);
    expect(brokenEngine.fromJSON(brokenJson.toJSON()).expect(0).ok).toBe(false);
    const emptyEngine = engineFor({ "shaders/empty.wgsl": "" });
    const empty = emptyEngine.query().files("shaders/empty.wgsl").declarations();
    expect(empty.expect(0).ok).toBe(true);
    expect(emptyEngine.fromJSON(empty.toJSON()).expect(0).ok).toBe(true);
  });
});
