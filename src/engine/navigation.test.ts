import fs from "node:fs";
import path from "node:path";

import { beforeAll, describe, expect, it, jest } from "@jest/globals";

import { QueryError, type Engine } from "./index";
import { captureFixture, fixtureDirectory, loadParser, openFixture, spans } from "./navigation.fixture";

let engine: Engine;
beforeAll(async () => {
  engine = await openFixture();
});

const audio = "src/audio/**";
const call = { kind: "call", target: { name: "beginRenderPass" } };
const encode = { kind: "function", name: "encodeSpectrum" };
const fail = (run: () => unknown): QueryError => {
  try {
    run();
  } catch (error) {
    return error as QueryError;
  }
  throw new Error("expected the query to fail");
};

describe("navigation matrix, TypeScript", () => {
  it("T1: both declarations, not the commented one", () => {
    expect(spans(engine.query().declarations(encode).all().items)).toEqual(["src/audio/encode.ts:5-14", "src/video/encode.ts:3-5"]);
  });

  it("T2: several, naming the count after the step and both places", () => {
    const error = fail(() => engine.query().declarations(encode).provider("typescript").one());
    expect(error.code).toBe("several");
    expect(error.trace.map(({ count }) => count)).toEqual([2, 2]);
    expect(error.places).toEqual(["src/audio/encode.ts:5", "src/video/encode.ts:3"]);
    expect(error.message).toContain("Expected one result, got 2 after step 2 of 2.");
    expect(error.message).toContain("Narrow with files(...) or where({attrs}).");
  });

  it("T3: the header spanning lines 5 to 8 is found inside the audio files", () => {
    expect(spans([engine.query().files(audio).declarations(encode).one()])).toEqual(["src/audio/encode.ts:5-14"]);
  });

  it("T4: the aliased call on line 10 reaches gpu/pass.ts, not the string on line 9", () => {
    const site = engine.query().files(audio).declarations(encode).sites(call).one();
    expect([site.location.line, site.location.column, site.text]).toEqual([10, 16, "openPass"]);
    const target = engine.query().files(audio).declarations(encode).sites(call).targets().one();
    expect([target.location.file, target.location.line]).toEqual(["src/gpu/pass.ts", 1]);
  });

  it("T5: three calls, one unresolved, and the unresolved import is a limit", () => {
    const result = engine.query().files(audio).sites({ kind: "call" }).all();
    expect(result.items.map(({ location, text, attrs }) => [location.line, text, attrs?.resolved])).toEqual([
      [10, "openPass", true], [11, "missingHelper", false], [12, "endRenderPass", true],
    ]);
    expect(result.limits.filter(({ kind }) => kind === "unresolved-import")).toEqual([]);
    expect(engine.query().files(audio).imports().all().limits.filter(({ kind }) => kind === "unresolved-import")
      .map(({ location }) => [location?.file, location?.line])).toEqual([["src/audio/encode.ts", 2]]);
  });

  it("T6: two real calls where a text search finds four", () => {
    const sites = engine.query().files("src/**/*.ts").sites(call).all().items;
    expect(sites.map(({ location }) => `${location.file}:${location.line}`)).toEqual(["src/audio/encode.ts:10", "src/video/encode.ts:4"]);
  });

  it("T7: one resolved import, and the unresolved one as a limit", () => {
    const explained = engine.query().files("src/audio/encode.ts").imports().explain();
    expect(explained.trace.map(({ count, places }) => [count, places])).toEqual([[1, ["src/audio/encode.ts:1"]], [1, ["src/gpu/pass.ts:1"]]]);
    expect(explained.limits.map(({ detail, kind, location }) => [kind, location?.line, detail])).toContainEqual(
      ["unresolved-import", 2, "import './not-there' did not resolve"]);
  });

  it("T8: a files filter does not shrink collection, so importedBy still sees both importers", () => {
    expect(engine.query().files("src/gpu/pass.ts").importedBy().all().items.map(({ location }) => location.file))
      .toEqual(["src/audio/encode.ts", "src/video/encode.ts"]);
  });

  it("T9: overloads keep distinct ids", () => {
    const items = engine.query().declarations({ name: "pick" }).all().items;
    expect(spans(items)).toEqual(["src/util/pick.ts:1-1", "src/util/pick.ts:2-2", "src/util/pick.ts:3-3"]);
    expect(new Set(items.map(({ id }) => id)).size).toBe(3);
  });
});

describe("navigation matrix, Rust", () => {
  const audioRs = "crates/render/src/audio.rs";

  it("R1: both functions, not the commented one", () => {
    expect(spans(engine.query().files("crates/render/src/**").declarations({ kind: "function", name: "encode_spectrum" }).all().items))
      .toEqual(["crates/render/src/audio.rs:6-11", "crates/render/src/video.rs:1-3"]);
  });

  it("R2: one literal on line 7, not the use or the call", () => {
    const [literal, ...rest] = engine.query().files(audioRs).sites({ kind: "literal", text: "begin_render_pass" }).all().items;
    expect(rest).toEqual([]);
    expect([literal.location.line, literal.attrs?.inMacro]).toEqual([9, false]);
    expect(engine.query().files(audioRs).declarations({ name: "encode_spectrum" }).sites({ kind: "literal" }).all().items).toHaveLength(1);
  });

  it("R3: written call sites resolve through the Rust call graph", () => {
    const query = engine.query().files(audioRs).sites({ kind: "call" });
    const result = query.all();
    expect(result.items.map(({ text, location }) => [text, location.line])).toEqual([["begin_render_pass", 10], ["frames.len", 10]]);
    expect(result.limits.filter(({ kind, provider }) => kind === "not-collected" && provider === "rust")).toEqual([]);
    const namedTargets = engine.query().files(audioRs).sites({ kind: "call", text: "begin_render_pass" }).targets({ kind: "calls" }).expect(1);
    const allTargets = query.targets({ kind: "calls" }).expect(1);
    const relevantLimits = (limits: typeof namedTargets.limits) =>
      limits.filter(({ kind }) => kind === "not-collected" || kind === "unresolved-call").map(({ kind }) => kind);
    expect([namedTargets.count, namedTargets.ok, relevantLimits(namedTargets.limits)]).toEqual([1, true, []]);
    expect([allTargets.count, allTargets.ok, relevantLimits(allTargets.limits)]).toEqual([1, false, ["unresolved-call"]]);
    expect(engine.query().files(audioRs).sites({ kind: "call", text: "begin_render_pass" }).targets({ kind: "calls" }).one().name)
      .toBe("begin_render_pass");
  });

  it("R4: the use on line 1 reaches gpu.rs", () => {
    const modules = engine.query().files(audioRs).imports().all().items;
    expect(modules.map(({ location }) => location.file)).toContain("crates/render/src/gpu.rs");
  });

  it("R5: parse and unresolved-use limits stay on their files while other Rust facts remain", () => {
    const broken = engine.query().files("crates/render/tests/broken.rs").all();
    expect(broken.items.map(({ location }) => location.file)).toEqual(["crates/render/tests/broken.rs"]);
    expect(broken.limits.filter(({ kind, location }) => kind === "parse-error" && location?.file === "crates/render/tests/broken.rs"))
      .toHaveLength(0);
    const good = engine.query().files("crates/render/src/audio.rs").declarations({ name: "encode_spectrum" }).all();
    expect(good.items).toHaveLength(1);
    expect(good.limits.filter(({ kind, location }) => kind === "unresolved-use" && location?.file === "crates/render/src/audio.rs"))
      .toHaveLength(1);
  });

  it("R6: an unreachable file is limited without dropping facts from its crate", () => {
    const unreachable = engine.query().files("crates/render/src/generated/river/index.rs").all();
    expect(unreachable.items).toEqual([]);
    expect(unreachable.limits.filter(({ kind, location }) => kind === "parse-error" && location?.file === "crates/render/src/generated/river/index.rs"))
      .toHaveLength(1);
    const declarations = engine.query().files(audioRs).declarations({ name: "encode_spectrum" }).all();
    expect(declarations.items).toHaveLength(1);
    expect(declarations.limits.filter(({ kind }) => kind === "parse-error")).toEqual([]);
  });

  it("R6 crate scope: files({ crate }) surfaces unreachable parse-error limits in that crate only", () => {
    const render = engine.query().files({ crate: "render" }).all();
    expect(render.limits.filter(({ kind, location }) => kind === "parse-error" && location?.file === "crates/render/src/generated/river/index.rs"))
      .toHaveLength(1);
    const base = engine.query().files({ crate: "base" }).all();
    expect(base.limits.filter(({ kind }) => kind === "parse-error")).toEqual([]);
  });

  it("R7: Cargo dependencies resolve when toml-eslint-parser is present, and missing parser limits crate queries without dropping source facts", async () => {
    const present = engine.query().files(audioRs).dependencies().all();
    expect(present.items.map(({ name }) => name)).toContain("base");
    expect(present.limits.filter(({ kind }) => kind === "not-collected")).toEqual([]);

    const parser = await loadParser();
    let isolated!: typeof import("./index");
    jest.isolateModules(() => {
      jest.doMock("node:module", () => {
        const actual = jest.requireActual("node:module") as typeof import("node:module");
        return {
          ...actual,
          createRequire: (filename: string | URL) => {
            const inner = actual.createRequire(filename);
            return Object.assign((id: string) => {
              if (id === "toml-eslint-parser") {
                throw Object.assign(new Error("Cannot find module 'toml-eslint-parser'"), { code: "MODULE_NOT_FOUND" });
              }
              return inner(id);
            }, inner);
          },
        };
      });
      isolated = require("./index") as typeof import("./index");
    });
    jest.dontMock("node:module");

    const withoutCargo = isolated.openEngine(captureFixture(), { providers: [isolated.rust({ parser })] });
    const dependencies = withoutCargo.query().files(audioRs).dependencies().all();
    expect(dependencies.items).toEqual([]);
    expect(dependencies.limits.some(({ detail, kind, provider }) =>
      kind === "not-collected" && provider === "rust" && detail.includes("dependencies facts"))).toBe(true);
    expect(withoutCargo.query().files({ crate: "render" }).all().limits.some(({ detail, kind, provider }) =>
      kind === "not-collected" && provider === "rust" && detail.includes("crates facts"))).toBe(true);
    expect(withoutCargo.query().files(audioRs).declarations({ name: "encode_spectrum" }).all().items).toHaveLength(1);
  });
});

/** What a reader gets from readFile plus indexOf: every occurrence, wherever it sits. */
const naive = (needle: string, glob: RegExp): string[] =>
  fs.readdirSync(fixtureDirectory, { recursive: true, encoding: "utf8" }).filter((file) => glob.test(file.split(path.sep).join("/"))).sort()
    .flatMap((file) => fs.readFileSync(path.join(fixtureDirectory, file), "utf8").split("\n")
      .flatMap((line, index) => line.includes(needle) ? [`${file.split(path.sep).join("/")}:${index + 1}`] : []));

const lines = (entities: readonly { location: { file: string; line: number } }[]): string[] =>
  entities.map(({ location }) => `${location.file}:${location.line}`);

describe("the text-scan oracle", () => {
  it("fails every row a scan cannot answer", () => {
    const rows: readonly (readonly [string, readonly string[], readonly string[]])[] = [
      ["T1", naive("function encodeSpectrum", /^src\/(?:audio|video)\/encode\.ts$/u), lines(engine.query().declarations(encode).all().items)],
      ["T3", naive("encodeSpectrum(frames", /^src\/audio\/encode\.ts$/u).slice(0, 1), lines(engine.query().files(audio).declarations(encode).all().items)],
      ["T4", naive("beginRenderPass(", /^src\/audio\/encode\.ts$/u).slice(0, 1), lines(engine.query().files(audio).sites(call).all().items)],
      ["T6", naive("beginRenderPass(", /^src\/.*\.ts$/u), lines(engine.query().files("src/**/*.ts").sites(call).all().items)],
      ["R1", naive("fn encode_spectrum", /\.rs$/u), lines(engine.query().files("crates/**").declarations({ kind: "function", name: "encode_spectrum" }).all().items)],
      ["R2", naive("begin_render_pass", /audio\.rs$/u), lines(engine.query().files("**/audio.rs").sites({ kind: "literal", text: "begin_render_pass" }).all().items)],
    ];
    for (const [row, scan, answer] of rows) expect({ answer: answer.length > 0, row, same: scan.join() === answer.join() }).toEqual({ answer: true, row, same: false });
  });

  it("fails T4 even when comments are masked first", () => {
    const masked = fs.readFileSync(path.join(fixtureDirectory, "src/audio/encode.ts"), "utf8").split("\n")
      .map((line) => line.replace(/\/\/.*$/u, ""));
    expect(masked.findIndex((line) => line.includes("beginRenderPass(")) + 1).toBe(9);
  });
});
