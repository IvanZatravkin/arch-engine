import { describe, expect, it } from "@jest/globals";

import { createSnapshot, SnapshotFileSystem } from "../snapshot";
import { openEngine } from "../engine";
import { storeCacheKey } from "../engine/cache";
import type { WgslParser, WgslParserResult } from "./bridge";
import { composeWgslFile, type WgslComposeRule } from "./compose";
import { decodeNagaError } from "./ir-contracts";
import { extractRustStringConst } from "./rust-const";
import { wgsl } from "./provider";

const source = "// 🧭\nfn main() {}";
const failed = (message = "invalid shader", errorSpans?: readonly { readonly start: number; readonly end: number }[]): WgslParserResult => ({
  syntax: { functions: [], aliases: [], types: [] },
  ir: { ok: false, version: "30.0.2", error: `error\n  ┌─ wgsl:4:3\n4 │ ${message}`, message, ...(errorSpans === undefined ? {} : { errorSpans }) },
});

const succeeded = (text: string): WgslParserResult => {
  const start = new TextEncoder().encode(text.slice(0, text.indexOf("fn main"))).length;
  const end = new TextEncoder().encode(text).length;
  return {
    syntax: { functions: [{ name: "main", stages: ["compute"], span: [start, end], calls: [], bindings: [] }], aliases: [], types: [] },
    ir: { ok: true, version: "30.0.2", functions: [{
      name: "main", span: { start: 0, end: 0 }, stage: "compute", locationDerived: true, isTrivial: true,
      canonicalForm: "ir", canonicalKind: "naga-ir", canonicalVersion: "30.0.2", canonicalCertainty: "structural (IR)", calls: [],
    }], entryPoints: [{ name: "main", stage: "compute", span: { start: 0, end: 0 }, inputs: [], outputs: [], accesses: [] }],
      bindings: [
        { name: "from_preamble", group: 0, binding: 0, addressSpace: "storage", storageAccess: "load",
          resourceClass: "storage-buffer", wgslType: "u32", structName: null, span: { start: 1, end: 5 } },
        { name: "authored", group: 0, binding: 1, addressSpace: "storage", storageAccess: "load",
          resourceClass: "storage-buffer", wgslType: "u32", structName: null, span: { start, end: start + 2 } },
      ],
    },
  };
};

const snapshot = (files: Readonly<Record<string, string>>, uncaptured: Parameters<typeof createSnapshot>[0]["uncaptured"] = []) =>
  new SnapshotFileSystem(createSnapshot({ files, uncaptured, label: "synthetic WGSL composition", source: "memory" }));

const parserFor = (parse: WgslParser["parse"]): WgslParser => ({ key: "synthetic", parse });

describe("WGSL composition", () => {
  it("tries configured fallbacks in order and maps UTF-8 spans, entry points, and diagnostics", () => {
    const seen: string[] = [];
    const parser = parserFor((text) => {
      seen.push(text);
      return text.startsWith("bad") ? failed() : succeeded(text);
    });
    const rule: WgslComposeRule = { shaders: ["shaders/*.wgsl"], preamble: [{ text: "bad" }], fallbackPreambles: [[{ text: "good" }]] };
    const result = composeWgslFile(snapshot({}), parser, [rule], "shaders/main.wgsl", source);
    expect(seen).toEqual([`bad\n\n${source}`, `good\n\n${source}`]);
    expect(result).toMatchObject({ syntax: { functions: [{ span: [8, 20] }] }, ir: {
      functions: [{ name: "main", span: { start: 8, end: 20 }, locationDerived: false }],
      entryPoints: [{ span: { start: 8, end: 20 } }], bindings: [{ name: "authored", span: { start: 8, end: 10 } }],
    } });

    const errorParser = parserFor(() => failed("bare mismatch", [{ start: 17, end: 19 }]));
    const error = composeWgslFile(snapshot({}), errorParser, [{ shaders: ["**/*.wgsl"], preamble: [{ text: "one\ntwo" }] }], "main.wgsl", source);
    expect(error).toMatchObject({ ir: { ok: false, message: "bare mismatch", errorSpans: [{ start: 8, end: 10 }],
      error: expect.stringContaining("wgsl:1:3\n1 │") } });

    const emptyCandidate = composeWgslFile(snapshot({}), parserFor(() => succeeded(source)),
      [{ shaders: ["**/*.wgsl"], preamble: [] }], "main.wgsl", source);
    expect(emptyCandidate).toMatchObject({ ir: { functions: [{ span: { start: 8, end: 20 }, locationDerived: false }] } });
  });

  it("uses sibling fallback only after preambles fail and fails closed on an uncaptured sibling", () => {
    const attempts: string[] = [];
    const parser = parserFor((text) => {
      attempts.push(text);
      return text.includes("alternative") && text.includes("shared declaration") ? succeeded(text) : failed();
    });
    const rule: WgslComposeRule = { shaders: ["**/*.wgsl"], preamble: [{ text: "base" }],
      fallbackPreambles: [[{ text: "alternative" }]], siblingFallback: ["main.wgsl", "shared.wgsl", "common.wgsl"] };
    const result = composeWgslFile(snapshot({ "fx/main.wgsl": source, "fx/shared.wgsl": "shared declaration" }), parser, [rule], "fx/main.wgsl", source);
    expect(attempts).toEqual([
      `base\n\n${source}`, `alternative\n\n${source}`,
      `base\nshared declaration\n\n${source}`, `alternative\nshared declaration\n\n${source}`,
    ]);
    expect(result).toMatchObject({ ir: { ok: true } });

    const hidden = snapshot({ "fx/main.wgsl": source }, [{ kind: "file", path: "fx/shared.wgsl", reason: "too-large", size: 42 }]);
    expect(composeWgslFile(hidden, parser, [rule], "fx/main.wgsl", source)).toMatchObject({
      compositionUnavailable: expect.stringContaining("uncaptured (too-large)"),
    });
    const absent = composeWgslFile(snapshot({}), parserFor(() => failed()),
      [{ shaders: ["*.wgsl"], preamble: [], siblingFallback: ["missing.wgsl"] }], "main.wgsl", source);
    expect(absent).toMatchObject({ ir: { ok: false } });
  });

  it("distinguishes absent and invalid configured preludes and keys composition configuration", () => {
    const parser = parserFor(() => succeeded(source));
    const passthrough: string[] = [];
    composeWgslFile(snapshot({}), parserFor((text) => { passthrough.push(text); return succeeded(text); }),
      [{ shaders: ["other/**/*.wgsl"], preamble: [{ text: "unused" }] }], "main.wgsl", source);
    expect(passthrough).toEqual([source]);
    const absent = composeWgslFile(snapshot({}), parser, [{ shaders: ["*.wgsl"], preamble: ["missing.wgsl"] }], "main.wgsl", source);
    expect(absent).toMatchObject({ compositionUnavailable: expect.stringContaining("absent") });
    const invalid = composeWgslFile(snapshot({ "constants.rs": "const PRELUDE: &str = format!(\"x\");" }), parser,
      [{ shaders: ["*.wgsl"], preamble: [{ file: "constants.rs", rustConst: "PRELUDE" }] }], "main.wgsl", source);
    expect(invalid).toMatchObject({ compositionUnavailable: expect.stringContaining("invalid") });
    const omitted = snapshot({}, [{ kind: "file", path: "missing.wgsl", reason: "too-large", size: 8 }]);
    expect(composeWgslFile(omitted, parser, [{ shaders: ["*.wgsl"], preamble: ["missing.wgsl"] }], "main.wgsl", source))
      .toMatchObject({ compositionUnavailable: expect.stringContaining("uncaptured") });
    expect(extractRustStringConst("const PRELUDE: &str = r##\"x\ny\"##;", "PRELUDE")).toEqual({ text: "x\ny" });
    expect(extractRustStringConst("const PRELUDE: &str = \"x\\ny\";", "PRELUDE")).toEqual({ text: "x\ny" });
    expect(extractRustStringConst("const PRELUDE: &str = \"\\u{1f9ed}\\x41\";", "PRELUDE")).toEqual({ text: "🧭A" });
    expect(extractRustStringConst("// const PRELUDE: &str = \"fake\";\nconst PRELUDE: &str = \"real\";", "PRELUDE"))
      .toEqual({ text: "real" });
    const plain = wgsl({ parser });
    const composed = wgsl({ parser, compose: [{ shaders: ["*.wgsl"], preamble: [{ text: "x" }] }] });
    expect(plain.configKey).not.toBe(composed.configKey);
    expect(composed.configKey).toContain("\"factsVersion\":7");
    const cacheKey = (text: string, provider = composed) => storeCacheKey(
      snapshot({ "main.wgsl": source, "prelude.wgsl": text }).provenance, [provider],
    );
    expect(cacheKey("first")).not.toBe(cacheKey("second"));
    expect(cacheKey("same", plain)).not.toBe(cacheKey("same", composed));
  });

  it("carries the bare Naga error into file-level query evidence", () => {
    const engine = openEngine(createSnapshot({ files: { "main.wgsl": source }, label: "WGSL diagnostic", source: "memory" }), {
      cache: false,
      providers: [wgsl({ parser: parserFor(() => failed("bare type mismatch", [{ start: 8, end: 10 }])), compose: [{ shaders: ["*.wgsl"], preamble: [] }] })],
    });
    const result = engine.query().files("main.wgsl").declarations()
      .where({ attrs: { canonicalKind: "naga-ir" } }).expect(0);
    expect(result.ok).toBe(false);
    expect(result.limits).toContainEqual(expect.objectContaining({
      kind: "not-collected", detail: expect.stringContaining("wgsl:4:3"), message: "bare type mismatch",
      location: { file: "main.wgsl", line: 2, column: 1 },
    }));
  });

  it("decodes bare Naga messages and UTF-8 byte spans from the bridge contract", () => {
    expect(decodeNagaError({ message: "type mismatch", error_spans: [{ start: 8, end: 10 }] }))
      .toEqual({ message: "type mismatch", errorSpans: [{ start: 8, end: 10 }] });
    expect(() => decodeNagaError({ message: "bad", error_spans: [{ start: 3, end: 2 }] })).toThrow("invalid error spans");
  });
});
