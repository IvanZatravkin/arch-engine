import { describe, expect, it } from "@jest/globals";

import { QueryError, parseQuery, serialiseQuery } from "./index";
import { openFixture } from "./navigation.fixture";

describe("the step list", () => {
  it("serialises equal queries to one string, whatever the key order", () => {
    const left = parseQuery({ steps: [["files", "src/audio/**"], ["declarations", { name: "encodeSpectrum", kind: "function" }]], v: 1 });
    const right = parseQuery("[[\"files\",\"src/audio/**\"],[\"declarations\",{\"kind\":\"function\",\"name\":\"encodeSpectrum\"}]]");
    expect(serialiseQuery(left)).toBe(serialiseQuery(right));
    expect(serialiseQuery(left)).toBe("{\"v\":1,\"steps\":[[\"files\",\"src/audio/**\"],[\"declarations\",{\"kind\":\"function\",\"name\":\"encodeSpectrum\"}]]}");
  });

  it("drops an empty argument", () => {
    expect(serialiseQuery(parseQuery([["declarations", {}], ["imports", { typeOnly: undefined }]]))).toBe("{\"v\":1,\"steps\":[[\"declarations\"],[\"imports\"]]}");
  });

  it.each([
    ["not JSON", "{"],
    ["no steps", "[]"],
    ["an unknown step", [["lookup"]]],
    ["an unknown key", [["declarations", { color: "red" }]]],
    ["a wrong argument type", [["declarations", { name: 3 }]]],
    ["a follow step opening the query", [["targets"]]],
    ["repositoryFiles after another step", [["files"], ["repositoryFiles"]]],
    ["a where without attrs", [["files"], ["where", {}]]],
    ["a bad heritage kind", [["declarations"], ["heritage", "mixes"]]],
    ["a missing heritage kind", [["declarations"], ["heritage"]]],
  ])("rejects %s as invalid-step", (_name, input) => {
    expect(() => parseQuery(input as string)).toThrow(QueryError);
    try {
      parseQuery(input as string);
    } catch (error) {
      expect((error as QueryError).code).toBe("invalid-step");
    }
  });

  it.each(["extends", "implements"])("accepts explicit heritage kind %s", (kind) => {
    expect(parseQuery([["declarations"], ["heritage", kind]])).toEqual([["declarations"], ["heritage", kind]]);
  });

  it("runs the same through the builder and through its JSON", async () => {
    const engine = await openFixture();
    const query = engine.query().files("src/audio/**").declarations({ kind: "function", name: "encodeSpectrum" }).sites({ kind: "call" });
    const loaded = engine.fromJSON(JSON.stringify(query.toJSON()));
    expect(loaded.all().items.map(({ id }) => id)).toEqual(query.all().items.map(({ id }) => id));
    expect(loaded.toString()).toBe(query.toString());
  });

  it("does not expose the promise assimilation hook when returned from an async helper", async () => {
    const engine = await openFixture();
    const query = await Promise.resolve(engine.query().files("src/audio/**"));
    expect(query.expect(4).ok).toBe(true);
  });

  it("accepts a non-empty string array in files(...) and rejects empty or non-string arrays", async () => {
    const engine = await openFixture();
    const query = engine.query().files(["src/audio/encode.ts", "src/video/encode.ts"]).declarations({ name: "encodeSpectrum" });
    expect(query.all().items.map(({ location }) => location.file)).toEqual(["src/audio/encode.ts", "src/video/encode.ts"]);
    expect(engine.fromJSON(query.toString()).all().items).toHaveLength(2);
    expect(() => parseQuery([["files", []]])).toThrow(QueryError);
    expect(() => parseQuery([["files", ["src/a.ts", 3]]])).toThrow(QueryError);
  });
});
