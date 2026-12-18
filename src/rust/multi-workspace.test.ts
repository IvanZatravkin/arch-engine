import { beforeAll, describe, expect, it } from "@jest/globals";

import { openEngine, readLimits, rust } from "../engine";
import { loadParser } from "../engine/navigation.fixture";
import { SnapshotFileSystem, createSnapshot, snapshotFromFiles, type Snapshot } from "../snapshot";

import { buildRustCargoFacts } from "./cargo";
import type { RustParser } from "./syntax";

let parser: RustParser;

beforeAll(async () => {
  parser = await loadParser();
});

const openRust = (snapshot: Snapshot) => openEngine(snapshot, {
  cache: false,
  providers: [rust({ parser, parserKey: "multi-workspace", inlineUsePaths: true })],
});

describe("Rust Cargo workspaces", () => {
  it("collects a workspace root, its member, and a standalone crate", () => {
    const files = {
      "one/Cargo.toml": "[workspace]\nmembers = [\"crates/x\"]\n[package]\nname = \"one\"\nversion = \"0.1.0\"\n",
      "one/src/lib.rs": "pub fn root() {}",
      "one/crates/x/Cargo.toml": "[package]\nname = \"x\"\nversion = \"0.1.0\"\n",
      "one/crates/x/src/lib.rs": "pub fn member() {}",
      "two/Cargo.toml": "[package]\nname = \"two\"\nversion = \"0.1.0\"\n",
      "two/src/lib.rs": "pub mod a;",
      "two/src/a.rs": "pub fn nested() {}",
    };
    const snapshot = snapshotFromFiles(files);
    const cargo = buildRustCargoFacts(new SnapshotFileSystem(snapshot))!;
    expect(cargo.crates.map(({ id, workspaceManifest }) => [id, workspaceManifest])).toEqual([
      ["one", "one/Cargo.toml"], ["x", "one/Cargo.toml"], ["two", undefined],
    ]);

    const engine = openRust(snapshot);
    expect(engine.query().files("two/src/a.rs").declarations({ kind: "function", name: "nested" }).expect(1).ok).toBe(true);
  });

  it("uses bare package names and manifest identity across colliding workspace crates", () => {
    const files = {
      "a/Cargo.toml": [
        "[package]\nname = \"foo\"\nversion = \"0.1.0\"",
        "[workspace]\nmembers = []",
        "[workspace.dependencies]\nown_dep = { package = \"local_a\", path = \"local/a\" }",
        "[workspace.lints.rust]\nunsafe_code = \"deny\"",
        "[dependencies]\nown_dep = { workspace = true }",
        "[lints]\nworkspace = true",
      ].join("\n"),
      "a/src/lib.rs": "pub mod shared;",
      "a/src/shared.rs": "pub struct Thing;",
      "a/src/bin/tool.rs": "use foo::shared::Thing;\nfn main() { let _ = Thing; let _ = foo::shared::Thing; }",
      "a/tests/it.rs": "use foo::shared::Thing;\n#[test] fn it() { let _ = Thing; let _ = foo::shared::Thing; }",
      "a/local/a/Cargo.toml": "[package]\nname = \"local_a\"\nversion = \"0.1.0\"\n",
      "a/local/a/src/lib.rs": "pub fn a() {}",
      "b/Cargo.toml": [
        "[package]\nname = \"foo\"\nversion = \"0.1.0\"",
        "[workspace]\nmembers = []",
        "[workspace.dependencies]\nown_dep = { package = \"local_b\", path = \"local/b\" }",
        "[workspace.lints.rust]\nunsafe_code = \"forbid\"",
        "[dependencies]\nown_dep = { workspace = true }",
        "[lints]\nworkspace = true",
      ].join("\n"),
      "b/src/lib.rs": "pub mod shared;",
      "b/src/shared.rs": "pub struct Thing;",
      "b/tests/it.rs": "use foo::shared::Thing;\n#[test] fn it() { let _ = Thing; let _ = foo::shared::Thing; }",
      "b/local/b/Cargo.toml": "[package]\nname = \"local_b\"\nversion = \"0.1.0\"\n",
      "b/local/b/src/lib.rs": "pub fn b() {}",
      "consumer/Cargo.toml": "[package]\nname = \"consumer\"\nversion = \"0.1.0\"\n[dependencies]\nfoo = { path = \"../b\" }\n",
      "consumer/src/lib.rs": "use foo::shared::Thing;\npub fn consume(_: Thing) {}",
    };
    const snapshot = snapshotFromFiles(files);
    const cargo = buildRustCargoFacts(new SnapshotFileSystem(snapshot))!;
    const fooCrates = cargo.crates.filter(({ packageName }) => packageName === "foo");
    expect(fooCrates.map(({ id }) => id).sort()).toEqual(["foo@a", "foo@b"]);
    expect(cargo.dependencies.filter(({ alias }) => alias === "own_dep").map(({ fromManifest, to }) => [fromManifest, to]))
      .toEqual([["a/Cargo.toml", "local_a"], ["b/Cargo.toml", "local_b"]]);
    expect(cargo.dependencies.find(({ fromManifest }) => fromManifest === "consumer/Cargo.toml")).toMatchObject({
      from: "consumer", to: "foo@b", toManifest: "b/Cargo.toml",
    });
    expect(cargo.limits).toEqual([]);

    const engine = openRust(snapshot);
    const useAt = (file: string) => engine.query().files(file).sites({ kind: "use" }).all().items;
    for (const [file, target] of [
      ["a/src/bin/tool.rs", "a/src/shared.rs"], ["a/tests/it.rs", "a/src/shared.rs"],
      ["b/tests/it.rs", "b/src/shared.rs"], ["consumer/src/lib.rs", "b/src/shared.rs"],
    ]) {
      expect(useAt(file).map(({ attrs }) => [attrs?.resolution, attrs?.targetFile])).toContainEqual(["local", target]);
    }
    for (const file of ["a/src/bin/tool.rs", "a/tests/it.rs", "b/tests/it.rs"]) {
      expect(useAt(file).some(({ attrs }) => attrs?.inlinePath === true && attrs.resolution === "local")).toBe(true);
    }

    const crates = engine.graph.entities("package").filter(({ subkind }) => subkind === "crate");
    const crateByManifest = new Map(crates.map((crate) => [crate.location.file, crate]));
    expect(engine.graph.relations(["crate-dependency"]).map(({ from, to }) => [from, to])).toContainEqual([
      crateByManifest.get("consumer/Cargo.toml")?.id, crateByManifest.get("b/Cargo.toml")?.id,
    ]);
    for (const [directory, id] of [["a", "foo@a"], ["b", "foo@b"]]) {
      expect(engine.query().files({ crate: id }).all().items.map(({ location }) => location.file)).toContain(`${directory}/src/lib.rs`);
    }

    const crateLints = engine.graph.entities("extension").filter(({ subkind, attrs }) => subkind === "cargo-lint" && attrs?.scope === "crate");
    const containment = new Set(engine.graph.relations(["contains"]).map(({ from, to }) => `${from}\0${to}`));
    for (const crate of fooCrates) {
      const entity = crateByManifest.get(crate.manifest)!;
      const lint = crateLints.find(({ location, attrs }) => location.file === crate.manifest && attrs?.inherited === true)!;
      expect(lint.attrs?.level).toBe(crate.manifest === "a/Cargo.toml" ? "deny" : "forbid");
      expect(containment.has(`${entity.id}\0${lint.id}`)).toBe(true);
    }
  });

  it("uses neutral module guidance and identifies unreadable ancestor manifests", () => {
    const snapshot = createSnapshot({
      files: {
        "missing/Cargo.toml": "[package]\nname = \"missing\"\nversion = \"0.1.0\"\n",
        "missing/src/lib.rs": "mod absent;",
        "captured/Cargo.toml": "this is not TOML",
        "virtual/Cargo.toml": "[workspace]\nmembers = [\"app\"]\n",
        "virtual/app/Cargo.toml": "[package]\nname = \"app\"\nversion = \"0.1.0\"\n",
        "virtual/app/src/lib.rs": "pub fn app() {}",
        "virtual/tools/note.rs": "pub fn note() {}",
        "captured/src/orphan.rs": "pub fn orphan() {}",
        "uncaptured/src/orphan.rs": "pub fn orphan() {}",
      },
      label: "rust-module-guidance",
      source: "memory",
      uncaptured: [{ kind: "file", path: "uncaptured/Cargo.toml", reason: "too-large" }],
    });
    const details = readLimits(openRust(snapshot), "rust").map(({ detail }) => detail);
    const allDetails = details.join("\n");
    expect(allDetails).not.toContain("ArchitectureConfig");
    expect(allDetails).toContain("widen the selected source globs to include it");
    expect(allDetails).toContain("Declare the module with `mod` from a reachable module, or exclude it from capture.");
    expect(allDetails).toContain("captured/Cargo.toml would own it but could not be read");
    expect(allDetails).toContain("uncaptured/Cargo.toml would own it but could not be read");
    expect(details).toContain("Rust module path for virtual/tools/note.rs is unknown because no captured crate root reaches it.");
  });
});
