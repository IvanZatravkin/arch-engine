import { describe, expect, it } from "@jest/globals";

import { createMemoryStoreCache, openEngine } from "../engine";
import { createSnapshot } from "../snapshot";

import { yaml } from "./index";

const fixture = (files: Readonly<Record<string, string>>) => openEngine(createSnapshot({ files, label: "yaml-fixture", source: "memory" }), { providers: [yaml()], cache: false });

describe("captured YAML paths", () => {
  it("queries mapping keys and sequence entries with exclusive source spans", () => {
    const engine = fixture({ "ci.yaml": "build:\n  script: make\n\nintegration:\n  script:\n    - make it\n  needs: [build]\n" });
    const paths = ["integration", "integration.script", "integration.script.0"].map((qualifiedName) =>
      engine.query().files("ci.yaml").declarations({ qualifiedName }).one());
    expect(paths.map(({ location }) => [location.line, location.endLine])).toEqual([[4, 7], [5, 6], [6, 6]]);
    expect(paths.map(({ subkind }) => subkind)).toEqual(["yaml-key", "yaml-key", "yaml-item"]);
  });

  it("preserves duplicate keys and records parser incompleteness", () => {
    const engine = fixture({ "duplicate.yml": "value: first\nvalue: second\n" });
    const result = engine.query().files("duplicate.yml").declarations({ qualifiedName: "value" }).all();
    expect(result.items.map(({ location }) => location.line)).toEqual([1, 2]);
    expect(result.limits).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "parse-error", provider: "yaml" })]));
  });

  it("marks unsupported paths, does not expand aliases, and handles root sequences", () => {
    const engine = fixture({
      "paths.yaml": "? [complex, key]\n: ignored\nsettings:\n  dotted.key: ignored\nsource: &source { visible: yes }\ncopy: *source\n",
      "root.yml": "- first\n- second\n",
    });
    const copy = engine.query().files("paths.yaml").declarations({ qualifiedName: "copy.visible" }).all();
    expect(copy.items).toHaveLength(0);
    expect(copy.limits.some(({ kind }) => kind === "not-collected")).toBe(true);
    expect(engine.query().files("paths.yaml").declarations().all().limits.filter(({ kind }) => kind === "not-collected").length).toBeGreaterThanOrEqual(3);
    expect(engine.query().files("root.yml").declarations({ qualifiedName: "0" }).one().subkind).toBe("yaml-item");
  });

  it("uses UTF-16 columns and marks additional documents incomplete", () => {
    const engine = fixture({ "unicode.yaml": "items: [😀, target]\r\n---\r\nignored: true\r\n" });
    const result = engine.query().files("unicode.yaml").declarations({ qualifiedName: "items.1" }).all();
    expect(result.items[0]?.location.column).toBe(13);
    expect(result.limits).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "parse-error", provider: "yaml" })]));
  });

  it("keeps facts, locations and limits identical on a cache hit", () => {
    const snapshot = createSnapshot({ files: { "duplicate.yaml": "key: one\nkey: two\n" }, label: "warm-fixture", source: "memory" });
    const cache = createMemoryStoreCache();
    const cold = openEngine(snapshot, { providers: [yaml()], cache }).query().files("duplicate.yaml").declarations().all();
    const warm = openEngine(snapshot, { providers: [yaml()], cache }).query().files("duplicate.yaml").declarations().all();
    expect(warm).toEqual(cold);
  });

  it("does not reuse a warm store across different YAML globs", () => {
    const snapshot = createSnapshot({
      files: { "alpha/in.yaml": "alpha: true\n", "beta/in.yaml": "beta: true\n" },
      label: "glob-cache-fixture", source: "memory",
    });
    const cache = createMemoryStoreCache();
    openEngine(snapshot, { providers: [yaml({ globs: ["alpha/**/*.yaml"] })], cache });

    const beta = openEngine(snapshot, { providers: [yaml({ globs: ["beta/**/*.yaml"] })], cache });
    expect(beta.query().files("beta/in.yaml").declarations({ qualifiedName: "beta" }).one().name).toBe("beta");
  });

  it("does not reuse a warm store across different YAML exclusions", () => {
    const snapshot = createSnapshot({
      files: { "alpha/in.yaml": "alpha: true\n", "beta/in.yaml": "beta: true\n" },
      label: "exclusion-cache-fixture", source: "memory",
    });
    const cache = createMemoryStoreCache();
    const alphaProvider = yaml({ excludedDirectories: ["alpha"], globs: ["config/**/*.yaml"] });
    expect([alphaProvider.sourceGlobs, alphaProvider.excludedDirectories]).toEqual([
      ["config/**/*.yaml"], ["alpha"],
    ]);
    openEngine(snapshot, { providers: [alphaProvider], cache });

    const alpha = openEngine(snapshot, { providers: [yaml({ excludedDirectories: ["beta"] })], cache });
    expect(alpha.query().files("alpha/in.yaml").declarations({ qualifiedName: "alpha" }).one().name).toBe("alpha");
  });
});
