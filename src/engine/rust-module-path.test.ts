import { beforeAll, describe, expect, it } from "@jest/globals";

import { clearStoreCache, createMemoryStoreCache, openEngine, rust } from "./index";
import { loadParser } from "./navigation.fixture";
import { snapshotFromFiles } from "../snapshot";

let parser: Awaited<ReturnType<typeof loadParser>>;

beforeAll(async () => { parser = await loadParser(); });

describe("Rust module paths", () => {
  it("selects authored file and inline paths with segment boundaries and stable use facts", () => {
    const engine = openEngine(snapshotFromFiles({
      "Cargo.toml": "[package]\nname = \"paths\"\nversion = \"0.1.0\"\n",
      "src/lib.rs": [
        "pub mod parent;",
        "pub mod inline { pub struct Inside; #[path = \"mounted.rs\"] pub mod mounted; }",
      ].join("\n"),
      "src/parent.rs": "pub mod a; pub mod b; pub mod bb;",
      "src/parent/a.rs": "pub struct Target;",
      "src/parent/b.rs": "use crate::parent::a::Target; pub fn access(_: Target) {}",
      "src/parent/bb.rs": "pub fn control() {}",
      "src/inline/mounted.rs": "pub struct Mounted;",
    }), { cache: false, providers: [rust({ parser, parserKey: "rust-module-path" })] });

    const fileQuery = engine.query().files().where({ modulePathPrefix: "crate::parent" });
    const files = fileQuery.all();
    expect(files.items.map(({ attrs }) => attrs?.modulePath).sort()).toEqual([
      "crate::parent", "crate::parent::a", "crate::parent::b", "crate::parent::bb",
    ]);
    expect(engine.fromJSON(fileQuery.toString()).inspect()).toEqual(fileQuery.inspect());
    expect(engine.query().files("src/parent/bb.rs").where({ modulePathPrefix: "crate::parent::b" }).all().items).toHaveLength(0);
    expect(engine.query().files("src/parent/a.rs").where({ attrs: { modulePath: "crate::parent::a" } }).expect(1).ok).toBe(true);
    expect(engine.query().declarations().where({ modulePathPrefix: "crate::inline" }).all().items
      .map(({ name, attrs }) => `${name}:${attrs?.modulePath}`).sort())
      .toEqual(["Inside:crate::inline", "Mounted:crate::inline::mounted", "inline:crate::inline", "mounted:crate::inline::mounted"].sort());

    const use = engine.query().files("src/parent/b.rs").sites({ kind: "use" }).one();
    expect([use.text, use.location.file]).toEqual(["crate::parent::a::Target", "src/parent/b.rs"]);
  });

  it("omits paths beneath recovered and conflicting mounts and reports only the path family", () => {
    const engine = openEngine(snapshotFromFiles({
      "Cargo.toml": "[package]\nname = \"limits\"\nversion = \"0.1.0\"\n",
      "src/lib.rs": "pub mod recovered; #[path = \"shared.rs\"] pub mod first; #[path = \"shared.rs\"] pub mod second;",
      "src/recovered.rs": "pub mod child; pub ???",
      "src/recovered/child.rs": "pub struct Hidden;",
      "src/shared.rs": "pub struct Shared; pub mod child;",
      "src/shared/child.rs": "pub struct Descendant;",
    }), { cache: false, providers: [rust({ parser, parserKey: "rust-module-path-limits" })] });

    const hidden = engine.query().files("src/recovered/child.rs").where({ modulePathPrefix: "crate::recovered" }).all();
    expect(hidden.items).toEqual([]);
    expect(hidden.limits.some(({ kind, detail }) => kind === "not-collected" && detail.includes("recovered ancestor"))).toBe(true);
    expect(hidden.limits.every(({ provider }) => provider === "rust")).toBe(true);
    const conflict = engine.query().files("src/shared.rs").where({ attrs: { modulePath: "crate::first" } }).all();
    expect(conflict.items).toEqual([]);
    expect(conflict.limits.map(({ kind, detail }) => [kind, detail])).toEqual([
      ["not-collected", expect.stringMatching(/crate::first.*crate::second/u)],
    ]);
    const descendant = engine.query().files("src/shared/child.rs");
    expect(descendant.where({ modulePathPrefix: "crate" }).expect(0).ok).toBe(false);
    expect(descendant.where({ attrs: { isCrateRoot: false } }).expect(1).ok).toBe(true);
  });

  it("reports missing explicit roots and leaves detached declarations without a fabricated path", () => {
    const engine = openEngine(snapshotFromFiles({
      "Cargo.toml": "[package]\nname = \"targets\"\nversion = \"0.1.0\"\n[[bin]]\nname = \"tool\"\npath = \"tools/main.rs\"",
      "src/main.rs": "fn main() {}",
      "src/detached.rs": "pub struct Detached; pub ???",
    }), { cache: false, providers: [rust({ parser })] });

    const result = engine.query().files({ crate: "targets" }).where({ modulePathPrefix: "crate" }).all();
    expect(result.items.map(({ location }) => location.file)).toEqual(["src/main.rs"]);
    expect(result.limits.filter(({ kind }) => kind === "not-collected").map(({ location }) => location?.file).sort())
      .toEqual(["src/detached.rs", "tools/main.rs"]);
    const detachedFile = engine.query().files("src/detached.rs");
    expect(detachedFile.declarations().all().limits.filter(({ kind }) => kind === "parse-error")).toHaveLength(1);
    const detached = detachedFile.where({ modulePathPrefix: "crate" }).expect(0);
    expect([detached.count, detached.ok]).toEqual([0, false]);
    const declarations = engine.query().declarations({ name: "Detached" });
    expect(declarations.all().items.map(({ attrs }) => attrs?.modulePath)).toEqual([undefined]);
    expect(declarations.where({ modulePathPrefix: "crate" }).expect(0).ok).toBe(false);
  });

  it("does not reuse a normalized store from before module paths were collected", () => {
    const snapshot = snapshotFromFiles({ "src/lib.rs": "pub struct Root;" });
    const cache = createMemoryStoreCache();
    const current = rust({ parser, parserKey: "module-path-cache" });
    const previousKey = current.configKey!.replace(/"modulePath":"v1",/u, "");
    openEngine(snapshot, { cache, providers: [{ ...current, configKey: previousKey,
      collect(files) {
        const result = current.collect(files);
        return { ...result, output: { ...result.output,
          entities: result.output.entities.map((entity) => ({
            ...entity, attrs: Object.fromEntries(Object.entries(entity.attrs ?? {}).filter(([key]) => key !== "modulePath")),
          })),
        } };
      },
    }] });
    clearStoreCache();
    expect(openEngine(snapshot, { cache, providers: [current] }).query().files()
      .where({ attrs: { modulePath: "crate" } }).expect(1).ok).toBe(true);
  });

  it("does not assign module paths to modules declared inside a block", () => {
    const engine = openEngine(snapshotFromFiles({
      "Cargo.toml": "[package]\nname = \"local\"\nversion = \"0.1.0\"\n",
      "src/lib.rs": "pub fn local() { mod nested { pub struct Hidden; } }",
    }), { cache: false, providers: [rust({ parser, parserKey: "rust-module-path-block" })] });

    const declarations = engine.query().declarations().all().items;
    expect(declarations.map(({ name }) => name)).toEqual(["local", "nested", "Hidden"]);
    expect(declarations.find(({ name }) => name === "nested")?.attrs?.modulePath).toBeUndefined();
    expect(declarations.find(({ name }) => name === "Hidden")?.attrs?.modulePath).toBeUndefined();
  });
});
