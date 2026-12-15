import { describe, expect, it } from "@jest/globals";
import fs from "node:fs";

import { openEngine } from "../engine";
import { createSnapshot } from "../snapshot";
import { createNagaOnlyWgslParser, type WgslParser } from "./bridge";
import { wgsl } from "./provider";
import { decodeNagaSuccess } from "./naga-response";

const helperVersion = "naga-30.0.2-v1";
const callerCanonical = "{\"kind\":\"naga-ir\",\"version\":\"30.0.2\",\"function\":{\"name\":null,\"arguments\":[{\"name\":null,\"ty\":0,\"binding\":null}],\"result\":{\"ty\":0,\"binding\":null},\"local_variables\":[],\"expressions\":[{\"FunctionArgument\":0},{\"CallResult\":0},{\"Literal\":{\"F32\":1.0}},{\"Binary\":{\"op\":\"Add\",\"left\":1,\"right\":2}}],\"named_expressions\":{},\"body\":[{\"Call\":{\"function\":0,\"arguments\":[0],\"result\":1}},{\"Emit\":{\"start\":3,\"end\":4}},{\"Return\":{\"value\":3}}],\"diagnostic_filter_leaf\":null}}";

const makeEngine = (files: Readonly<Record<string, string>>, parser: WgslParser, compose = false) => openEngine(
  createSnapshot({ files, label: "WGSL helper equivalence", source: "memory" }),
  { cache: false, providers: [wgsl({ parser, ...(compose ? { compose: [{ shaders: ["shaders/caller.wgsl"], preamble: ["shaders/shared.wgsl"] }] } : {}) })] },
);

const helperQuery = (engine: ReturnType<typeof makeEngine>, file: string) => engine
  .query().files(file).declarations().where({ attrs: { helperEquivalenceVersion: helperVersion, isTrivial: false } });

describe("WGSL helper equivalence through real Naga WASM", () => {
  it("tracks reached callee changes while preserving the labelled caller form", () => {
    const parser = createNagaOnlyWgslParser(fs.readFileSync(`${__dirname}/naga_bridge.wasm`), "real-naga-helper-equivalence");
    const source = (value: string) => `fn callee(x: f32) -> f32 { return x * ${value}; }\nfn caller(x: f32) -> f32 { return callee(x) + 1.0; }`;
    const before = makeEngine({ "shaders/main.wgsl": source("2.0") }, parser);
    const after = makeEngine({ "shaders/main.wgsl": source("3.0") }, parser);
    const beforeCaller = helperQuery(before, "shaders/main.wgsl").all().items.find(({ name }) => name === "caller");
    const afterCaller = helperQuery(after, "shaders/main.wgsl").all().items.find(({ name }) => name === "caller");

    expect(beforeCaller?.attrs?.canonicalForm).toBe(callerCanonical);
    expect(afterCaller?.attrs?.canonicalForm).toBe(callerCanonical);
    expect(beforeCaller?.attrs?.helperEquivalenceForm).not.toBe(afterCaller?.attrs?.helperEquivalenceForm);
    expect(beforeCaller?.attrs?.helperEquivalenceVersion).toBe(helperVersion);
  });

  it("keeps equivalent forms stable across declaration order and captured prelude boundaries", () => {
    const parser = createNagaOnlyWgslParser(fs.readFileSync(`${__dirname}/naga_bridge.wasm`), "real-naga-helper-equivalence");
    const caller = "fn caller(x: f32) -> f32 { return a(x) - b(x); }";
    const shared = (reverse: boolean, changed = false) => {
      const a = `fn a(x: f32) -> f32 { return x * ${changed ? "3.0" : "2.0"}; }`;
      const b = "fn b(x: f32) -> f32 { return x + 3.0; }";
      return reverse ? `${b}\n${a}` : `${a}\n${b}`;
    };
    const first = makeEngine({
      "shaders/caller.wgsl": caller,
      "shaders/shared.wgsl": shared(false),
    }, parser, true);
    const changed = makeEngine({
      "shaders/caller.wgsl": caller,
      "shaders/shared.wgsl": shared(false, true),
    }, parser, true);
    const reordered = makeEngine({
      "shaders/caller.wgsl": caller,
      "shaders/shared.wgsl": shared(true),
    }, parser, true);
    const unrelated = makeEngine({
      "shaders/caller.wgsl": `struct Unused { value: f32, }\nvar<private> spare: f32;\nfn unused(y: f32) -> f32 { return y * 9.0; }\n${shared(true)}\n${caller}`,
    }, parser);
    const firstCaller = helperQuery(first, "shaders/caller.wgsl").all().items.find(({ name }) => name === "caller");
    const changedCaller = helperQuery(changed, "shaders/caller.wgsl").all().items.find(({ name }) => name === "caller");
    const reorderedCaller = helperQuery(reordered, "shaders/caller.wgsl").all().items.find(({ name }) => name === "caller");
    const unrelatedCaller = helperQuery(unrelated, "shaders/caller.wgsl").all().items.find(({ name }) => name === "caller");
    expect(firstCaller?.attrs?.helperEquivalenceForm).not.toBe(changedCaller?.attrs?.helperEquivalenceForm);
    expect(firstCaller?.attrs?.helperEquivalenceForm).toBe(reorderedCaller?.attrs?.helperEquivalenceForm);
    expect(firstCaller?.attrs?.helperEquivalenceForm).toBe(unrelatedCaller?.attrs?.helperEquivalenceForm);
    expect(firstCaller?.location).toMatchObject({ file: "shaders/caller.wgsl", line: 1 });
  });

  it("fails closed for an older bridge even when the file has no functions", () => {
    const parser: WgslParser = {
      key: "legacy-empty-naga-bridge",
      parse: () => ({ syntax: { functions: [], aliases: [], types: [] }, ir: { ok: true, version: "30.0.2", functions: [] } }),
    };
    const engine = makeEngine({ "shaders/empty.wgsl": "" }, parser);
    const result = helperQuery(engine, "shaders/empty.wgsl").expect(0);
    expect(result.ok).toBe(false);
    expect(engine.query().files("shaders/empty.wgsl").declarations()
      .where({ attrs: { canonicalKind: "naga-ir" } }).expect(0).ok).toBe(true);
    expect(result.limits.some(({ detail }) => detail.includes("wgsl:canonical:ir:helper-equivalence:naga-30.0.2-v1"))).toBe(true);
  });

  it("scopes mixed bridge versions to the affected file, including empty successes", () => {
    const parser: WgslParser = {
      key: "mixed-naga-helper-capabilities",
      parse: (source) => ({
        syntax: { functions: [], aliases: [], types: [] },
        ir: {
          ok: true, version: "30.0.2", functions: [],
          ...(source === "" ? { helperEquivalenceVersion: helperVersion } : {}),
        },
      }),
    };
    const engine = makeEngine({ "shaders/current.wgsl": "", "shaders/old.wgsl": "// no helpers" }, parser);
    expect(helperQuery(engine, "shaders/current.wgsl").expect(0).ok).toBe(true);
    const mixed = helperQuery(engine, "shaders/*.wgsl").expect(0);
    expect(mixed.ok).toBe(false);
    expect(mixed.limits.map(({ location }) => location?.file)).toEqual(["shaders/old.wgsl"]);
  });

  it("carries a helper form through the paired parser's unique syntax witness", () => {
    const source = "fn unique() {}";
    const parser: WgslParser = {
      key: "paired-parser-with-helper-equivalence",
      parse: () => ({
        syntax: { functions: [{ name: "unique", stages: [], span: [0, source.length], calls: [], bindings: [] }], aliases: [], types: [] },
        ir: { ok: true, version: "30.0.2", helperEquivalenceVersion: helperVersion, functions: [{
          name: "unique", span: { start: 0, end: source.length }, stage: null, locationDerived: false,
          isTrivial: false, canonicalForm: "labelled-ir", canonicalKind: "naga-ir", canonicalVersion: "30.0.2",
          canonicalCertainty: "structural (IR)", helperEquivalenceVersion: helperVersion,
          helperEquivalenceForm: "paired-helper-form", calls: [],
        }] },
      }),
    };
    const result = helperQuery(makeEngine({ "shaders/paired.wgsl": source }, parser), "shaders/paired.wgsl").one();
    expect(result.attrs).toMatchObject({ helperEquivalenceVersion: helperVersion, helperEquivalenceForm: "paired-helper-form" });
  });

  it("reports a located limit when a capable bridge withholds one helper form", () => {
    const source = "fn caller() {}";
    const parser: WgslParser = {
      key: "versioned-naga-with-one-incomplete-helper",
      parse: () => ({
        syntax: { functions: [{ name: "caller", stages: [], span: [0, source.length], calls: [], bindings: [] }], aliases: [], types: [] },
        ir: { ok: true, version: "30.0.2", helperEquivalenceVersion: helperVersion, functions: [{
          name: "caller", span: { start: 0, end: source.length }, stage: null, locationDerived: false,
          isTrivial: false, canonicalForm: "labelled-ir", canonicalKind: "naga-ir", canonicalVersion: "30.0.2",
          canonicalCertainty: "structural (IR)", helperEquivalenceVersion: helperVersion,
          helperEquivalenceError: "output budget exceeded", calls: [],
        }] },
      }),
    };
    const engine = makeEngine({ "shaders/incomplete.wgsl": source }, parser);
    const result = helperQuery(engine, "shaders/incomplete.wgsl").expect(0);
    expect(result.ok).toBe(false);
    const legacy = engine.query().files("shaders/incomplete.wgsl").declarations()
      .where({ attrs: { canonicalKind: "naga-ir" } }).all();
    expect(legacy.items[0]?.attrs?.canonicalForm).toBe("labelled-ir");
    expect(legacy.limits).toEqual(result.limits);
    expect(result.limits).toContainEqual(expect.objectContaining({
      detail: expect.stringContaining("output budget exceeded"),
      location: expect.objectContaining({ file: "shaders/incomplete.wgsl", line: 1 }),
    }));
  });
});

describe("Shader helper queries over captured modules", () => {
  const parser = createNagaOnlyWgslParser(fs.readFileSync(`${__dirname}/naga_bridge.wasm`), "wesl-helpers");
  const shaders = "rust/crates/scene-state/shaders";
  const glob = "rust/crates/*/shaders/**/*.{wgsl,wesl}";
  const control = {
    [`${shaders}/a.wgsl`]: "fn shared_a(x: f32) -> f32 { return x * 2.0; }\n",
    [`${shaders}/b.wgsl`]: "fn shared_b(x: f32) -> f32 { return x * 3.0; }\n",
  };
  const helpers = (files: Record<string, string>) => helperQuery(openEngine(
    createSnapshot({ files: { ...control, ...files }, source: "memory", label: "shader helpers" }),
    { cache: false, providers: [wgsl({ parser, globs: [glob], compose: [{ shaders: [glob], preamble: [] }] })] },
  ), glob).all();

  it("finds both reuse groups with one declaration per authored helper", () => {
    const imported = (value: string) => helpers({
      "rust/crates/scene-state/wesl.toml": "root = \"shaders\"\n",
      [`${shaders}/util.wesl`]: `fn multiply(x: f32) -> f32 { return x * ${value}; }\n`,
      [`${shaders}/a.wesl`]: "import super::util::multiply;\nfn wrap_a(x: f32) -> f32 { return multiply(x) + 1.0; }\n",
      [`${shaders}/b.wesl`]: "import super::util::multiply;\nfn wrap_b(x: f32) -> f32 { return multiply(x) + 1.0; }\n",
    });
    const result = imported("2.0");
    expect(result.limits).toEqual([]);
    expect(result.items.map(({ name, location }) => `${name} ${location.file}:${location.line}`).sort()).toEqual([
      `multiply ${shaders}/util.wesl:1`, `shared_a ${shaders}/a.wgsl:1`, `shared_b ${shaders}/b.wgsl:1`,
      `wrap_a ${shaders}/a.wesl:2`, `wrap_b ${shaders}/b.wesl:2`,
    ]);
    const forms = Object.fromEntries(result.items.map(({ name, attrs }) => [name, attrs?.helperEquivalenceForm]));
    expect(forms.wrap_a).toBe(forms.wrap_b);
    expect(forms.multiply).toBe(forms.shared_a);
    expect(new Set(Object.values(forms)).size).toBe(3);
    const changed = imported("3.0");
    expect(changed.limits).toEqual([]);
    const changedCaller = changed.items.find(({ name }) => name === "wrap_a");
    expect(changedCaller?.attrs?.helperEquivalenceForm).toEqual(expect.any(String));
    expect(changedCaller?.attrs?.helperEquivalenceForm).not.toBe(forms.wrap_a);
  });

  it("links item and inline references even when a sibling module shares the item name", () => {
    const engine = makeEngine({
      "wesl.toml": "root = \"shaders\"",
      "shaders/util.wesl": "fn multiply(x: f32) -> f32 { return x * 2.0; }\nfn μ(x: f32) -> f32 { return x * 2.0; }",
      "shaders/util/multiply.wesl": "fn unrelated() {}",
      "shaders/item.wesl": "import super::util::multiply;\nfn item(x: f32) -> f32 { return multiply(x) + 1.0; }",
      "shaders/unicode.wesl": "import super::util::μ;\nfn unicode(x: f32) -> f32 { return μ(x) + 1.0; }",
      "shaders/inline.wesl": "fn inline_ref(x: f32) -> f32 { return super::util::multiply(x) + 1.0; }",
    }, parser);
    const forms = ["item", "unicode", "inline"].map((file) => {
      const result = helperQuery(engine, `shaders/${file}.wesl`).all();
      expect(result.limits).toEqual([]);
      expect(result.items.map(({ name }) => name)).toEqual([file === "inline" ? "inline_ref" : file]);
      return result.items[0]?.attrs?.helperEquivalenceForm;
    });
    expect(new Set(forms).size).toBe(1);
    for (const file of ["item", "unicode"]) {
      const imports = engine.query().files(`shaders/${file}.wesl`).sites({ kind: "import" }).imports();
      expect(imports.one().location.file).toBe("shaders/util.wesl");
    }
  });

  it.each<[string, string, number, number]>([
    ["import super::util::multiply;\n\n\n\n", "    return multiply(x) + oops;", 6, 26],
    ["// 🧭\n\n", "    return /* oops */ x + oops;", 4, 27],
  ])("maps a lowered Naga error to its authored token for case %#", (prefix, lineText, line, column) => {
    const file = `${shaders}/main.wesl`;
    const result = helpers({
      [`${shaders}/util.wesl`]: "fn multiply(x: f32) -> f32 { return x * 2.0; }",
      [file]: `${prefix}fn wrapper(x: f32) -> f32 {\n${lineText}\n}`,
    });
    expect(result.limits).toEqual([expect.objectContaining({
      kind: "parse-error", location: expect.objectContaining({ file, line, column }),
      detail: expect.stringContaining(`${file}:${line}:${column}\n${lineText}`), message: expect.stringContaining("oops"),
    })]);
    expect(result.limits[0]?.detail).not.toContain("wgsl:");
  });

  it("surfaces one WESL compiler diagnostic at the malformed shader", () => {
    const file = `${shaders}/broken.wesl`;
    const result = helpers({ [file]: "fn broken( -> {\n" });
    expect(result.items.map(({ name }) => name).sort()).toEqual(["shared_a", "shared_b"]);
    expect(result.limits).toEqual([expect.objectContaining({
      kind: "parse-error", location: expect.objectContaining({ file, line: 1, column: 12 }),
      detail: expect.stringContaining("WESL compile error"), message: expect.stringContaining("fn broken("),
    })]);
  });

  it("collects mixed-case shader extensions without folding directories or changing anchors", () => {
    const result = helpers({
      [`${shaders}/two.WGSL`]: "fn duplicate_upper(x: f32) -> f32 { return x * 2.0; }\n",
      [`${shaders}/util.WeSl`]: "// 🧭\nfn multiply(x: f32) -> f32 { return x * 3.0; }",
      [`${shaders}/call.WESL`]: "import super::util::multiply;\nfn caller(x: f32) -> f32 { return multiply(x) + 1.0; }",
      "rust/crates/scene-state/Shaders/no.WgSl": "fn excluded(x: f32) -> f32 { return x * 2.0; }",
    });
    expect(result.limits).toEqual([]);
    expect(result.items.map(({ name }) => name).sort()).toEqual(["caller", "duplicate_upper", "multiply", "shared_a", "shared_b"]);
    const upper = result.items.find(({ name }) => name === "duplicate_upper");
    expect(upper?.location.file).toBe(`${shaders}/two.WGSL`);
    expect(upper?.attrs?.helperEquivalenceForm).toBe(result.items.find(({ name }) => name === "shared_a")?.attrs?.helperEquivalenceForm);
    expect(result.items.find(({ name }) => name === "multiply")?.location).toMatchObject({ file: `${shaders}/util.WeSl`, line: 2 });
  });

  it("reports a lone withdrawal even when the parser drops the entire version marker", () => {
    const file = "only.wgsl";
    const engine = makeEngine({ [file]: "fn lone(x: f32) -> f32 { return x * 2.0; }" }, {
      key: "unversioned-withdrawal", parse(source) {
        const { ir } = parser.parse(source);
        if (!ir?.ok) throw new Error("Expected valid shader");
        return { syntaxUnavailable: "IR only", ir: {
          ...ir, helperEquivalenceVersion: undefined,
          functions: ir.functions.map((fn) => ({ ...fn, helperEquivalenceVersion: undefined,
            helperEquivalenceForm: undefined, helperEquivalenceError: "unsupported form" })),
        } };
      },
    });
    const result = helperQuery(engine, file).expect(0);
    expect(result.ok).toBe(false);
    expect(result.limits.map(({ detail }) => detail)).toEqual(["Naga helper-equivalence form is unavailable for lone: unsupported form"]);
  });

  it("keeps sibling evidence and names the withdrawn helper even without its per-function version", () => {
    const file = "withdrawn.wgsl";
    const fn = { stage: null, location_derived: false, is_trivial: false, canonical_form: "labelled", calls: [],
      canonical_kind: "naga-ir", canonical_version: "30.0.2", canonical_certainty: "structural (IR)" };
    const ir = decodeNagaSuccess({
      helper_equivalence_version: helperVersion, bindings: [], structs: [], entry_points: [],
      functions: [
        { ...fn, name: "a", span: { start: 0, end: 9 }, helper_equivalence_version: helperVersion, helper_equivalence_form: "kept" },
        { ...fn, name: "b", span: { start: 10, end: 19 }, helper_equivalence_error: "budget exceeded" },
      ],
    }, "30.0.2");
    const engine = makeEngine({ [file]: "fn a() {}\nfn b() {}" }, {
      key: "withdrawn", parse: () => ({ syntaxUnavailable: "IR only", ir }),
    });
    const query = helperQuery(engine, file);
    expect(query.all().items.map(({ name }) => name)).toEqual(["a"]);
    expect(query.expect(1).ok).toBe(false);
    expect(query.all().limits).toEqual([expect.objectContaining({
      kind: "not-collected", location: expect.objectContaining({ file, line: 2 }),
      detail: "Naga helper-equivalence form is unavailable for b: budget exceeded",
    })]);
  });
});
