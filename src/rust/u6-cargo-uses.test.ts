import { beforeAll, describe, expect, it } from "@jest/globals";

import { openEngine, readLimits, rust } from "../engine";
import { loadParser } from "../engine/navigation.fixture";
import type { RustProviderOptions } from "../engine/rust-provider";
import { SnapshotFileSystem, createSnapshot, snapshotFromFiles } from "../snapshot";

import { buildRustCargoFacts } from "./cargo";
import type { RustParser } from "./syntax";

let parser: RustParser;

beforeAll(async () => {
  parser = await loadParser();
});

const openRust = (files: Readonly<Record<string, string>>, options?: Partial<RustProviderOptions>) =>
  openEngine(snapshotFromFiles(files), {
    cache: false,
    providers: [rust({ parser, parserKey: "u6-cargo-uses", ...options })],
  });

describe("Cargo workspace/crate lints and limits", () => {
  it("parses root [workspace.lints] alongside [package]/[lints] without entity ID collisions", () => {
    const engine = openRust({
      "Cargo.toml": [
        "[workspace]",
        "members = [\".\", \"crates/sim_a\", \"crates/render_b\"]",
        "[workspace.lints.rust]",
        "unsafe_code = \"forbid\"",
        "missing_docs = \"warn\"",
        "[workspace.lints.clippy]",
        "all = { level = \"deny\", priority = -1 }",
        "[package]",
        "name = \"root_app\"",
        "version = \"0.1.0\"",
        "[lints]",
        "workspace = true",
      ].join("\n"),
      "src/lib.rs": "pub fn root_fn() {}",
      "crates/sim_a/Cargo.toml": "[package]\nname = \"sim_a\"\nversion = \"0.1.0\"\n[lints.clippy]\nworkspace = true\nunwrap_used = { level = \"deny\", priority = 1 }\n",
      "crates/sim_a/src/lib.rs": "pub fn sim_fn() {}",
      "crates/render_b/Cargo.toml": "[package]\nname = \"render_b\"\nversion = \"0.1.0\"\n",
      "crates/render_b/src/lib.rs": "pub fn render_fn() {}",
    });

    const packages = engine.graph.entities("package");
    expect(packages.map(({ name, subkind }) => [name, subkind])).toEqual([
      ["root_app", "crate"],
      ["sim_a", "crate"],
      ["render_b", "crate"],
    ]);
    expect(packages.find(({ name }) => name === "root_app")?.attrs).toMatchObject({
      hasLints: true,
      lintsInherited: true,
    });
    expect(packages.find(({ name }) => name === "sim_a")?.attrs).toMatchObject({
      hasLints: true,
      lintsInherited: true,
    });
    expect(packages.find(({ name }) => name === "render_b")?.attrs).toMatchObject({
      hasLints: false,
      lintsInherited: false,
    });

    const lintEntities = engine.graph.entities("extension").filter(({ subkind }) => subkind === "cargo-lint");
    expect(new Set(lintEntities.map(({ id }) => id)).size).toBe(lintEntities.length);
    const workspaceLints = lintEntities.filter(({ attrs }) => attrs?.scope === "workspace");
    expect(workspaceLints.map(({ attrs, qualifiedName }) => [qualifiedName, attrs?.level, attrs?.priority])).toEqual([
      ["rust::unsafe_code", "forbid", undefined],
      ["rust::missing_docs", "warn", undefined],
      ["clippy::all", "deny", -1],
    ]);

    const simUnwrap = lintEntities.find(({ attrs, qualifiedName }) =>
      attrs?.scope === "crate" && attrs?.crate === "sim_a" && qualifiedName === "clippy::unwrap_used");
    expect(simUnwrap?.attrs).toMatchObject({ inherited: false, level: "deny", priority: 1 });
  });

  it("keeps virtual workspace packages crate-only and reports missing workspace lints and symlink Cargo.toml", () => {
    const virtualEngine = openRust({
      "Cargo.toml": "[workspace]\nmembers = [\"crates/sim_a\"]\n[workspace.lints.rust]\nunsafe_code = \"forbid\"\n",
      "crates/sim_a/Cargo.toml": "[package]\nname = \"sim_a\"\nversion = \"0.1.0\"\n[lints]\nworkspace = true\n",
      "crates/sim_a/src/lib.rs": "pub fn sim_fn() {}",
    });
    expect(virtualEngine.graph.entities("package").map(({ name, subkind }) => [name, subkind])).toEqual([["sim_a", "crate"]]);
    expect(virtualEngine.graph.entities("extension").filter(({ attrs }) => attrs?.scope === "workspace")).toHaveLength(1);

    const missingRoot = createSnapshot({
      files: {
        "crates/sim_a/Cargo.toml": "[package]\nname = \"sim_a\"\nversion = \"0.1.0\"\n[lints]\nworkspace = true\n",
        "crates/sim_a/src/lib.rs": "pub fn sim_fn() {}",
      },
      label: "missing-workspace-lints",
      source: "memory",
      uncaptured: [{ kind: "symlink", path: "crates/linked/Cargo.toml", reason: "symlink-not-followed" }],
    });
    const cargo = buildRustCargoFacts(new SnapshotFileSystem(missingRoot))!;
    expect(cargo.limits).toEqual(expect.arrayContaining([
      expect.objectContaining({ file: "crates/sim_a/Cargo.toml", kind: "not-collected" }),
      expect.objectContaining({ file: "crates/linked/Cargo.toml", kind: "not-collected" }),
    ]));
    const limitedEngine = openEngine(missingRoot, { cache: false, providers: [rust({ parser, parserKey: "u6-limited" })] });
    expect(readLimits(limitedEngine, "rust").filter(({ kind }) => kind === "not-collected").length).toBeGreaterThanOrEqual(2);
  });
});

describe("Rust site:use attributes, resolutions, and moduleKind", () => {
  it("records inCfgTest, braced leaf spans, and external/unresolved/unparsed/unverified resolutions", () => {
    const engine = openRust({
      "Cargo.toml": "[package]\nname = \"sim_a\"\nversion = \"0.1.0\"\n",
      "src/lib.rs": [
        "pub mod alpha;",
        "pub mod bag;",
        "#[cfg(test)] mod test_only;",
        "use std::collections::HashMap;",
        "use crate::alpha::{One, sub::Two as AliasedTwo};",
        "use crate::bag::UnverifiedItem;",
        "use crate::missing::Absent;",
        "use crate::;",
        "#[cfg(test)] use crate::alpha::One as CfgOne;",
        "#[cfg(all(test, feature = \"extra\"))] use crate::alpha::One as AllCfgOne;",
        "#[cfg(not(test))] use crate::alpha::One as ProdOne;",
        "#[test] fn plain_test() { use crate::alpha::One as TestFnOne; let _ = TestFnOne; }",
      ].join("\n"),
      "src/alpha.rs": "pub struct One;\npub mod sub;\n",
      "src/alpha/sub.rs": "pub struct Two;",
      "src/bag.rs": "pub use crate::alpha::*;",
      "src/test_only.rs": "use crate::alpha::One;",
    });

    const libUses = engine.query().files("src/lib.rs").sites({ kind: "use" }).all().items;
    const byLine = (line: number) => libUses.find(({ location }) => location.line === line);

    expect(byLine(4)?.attrs).toMatchObject({ external: true, resolution: "external" });
    expect(byLine(6)?.attrs).toMatchObject({
      resolution: "unverified",
      targetFile: "src/bag.rs",
    });
    expect(byLine(7)?.attrs?.resolution).toBe("unresolved");
    expect(libUses.some(({ attrs, location }) => location.line === 8 && attrs?.resolution === "unparsed")).toBe(true);

    const line5Leaves = libUses.filter(({ location }) => location.line === 5);
    const oneLeaf = line5Leaves.find(({ attrs }) => attrs?.targetFile === "src/alpha.rs");
    const twoLeaf = line5Leaves.find(({ attrs }) => attrs?.targetFile === "src/alpha/sub.rs");
    expect(oneLeaf?.attrs).toMatchObject({ inCfgTest: false, resolution: "local", targetFile: "src/alpha.rs" });
    expect(twoLeaf?.attrs).toMatchObject({ inCfgTest: false, resolution: "local", targetFile: "src/alpha/sub.rs" });
    // Braced leaves keep their own spans rather than sharing the outer declaration column.
    expect(oneLeaf?.location.column).not.toBe(twoLeaf?.location.column);
    expect(oneLeaf?.location.column).toBeGreaterThan(1);

    expect(byLine(9)?.attrs?.inCfgTest).toBe(true);
    expect(byLine(10)?.attrs?.inCfgTest).toBe(true);
    expect(byLine(11)?.attrs?.inCfgTest).toBe(false);
    expect(byLine(12)?.attrs?.inCfgTest).toBe(false);

    // Uses inside a module reachable only through #[cfg(test)] inherit inCfgTest: true.
    const testModUse = engine.query().files("src/test_only.rs").sites({ kind: "use" }).one();
    expect(testModUse.attrs?.inCfgTest).toBe(true);
    expect(engine.query().files("src/lib.rs").sites({ kind: "use" }).all().limits.some(({ kind }) => kind === "unresolved-use")).toBe(true);
  });

  it("applies Cargo default moduleKinds and respects custom options.moduleKinds without overriding non-production kinds", () => {
    const engine = openRust({
      "Cargo.toml": [
        "[package]",
        "name = \"kinds_pkg\"",
        "version = \"0.1.0\"",
        "[[test]]",
        "name = \"custom_it\"",
        "path = \"custom_tests/spec.rs\"",
        "[[bench]]",
        "name = \"perf\"",
        "path = \"benches/perf.rs\"",
        "[[example]]",
        "name = \"sample\"",
        "path = \"demos/sample.rs\"",
      ].join("\n"),
      "src/lib.rs": "pub mod gen_mod;\n#[cfg(test)] mod cfg_gen;",
      "src/gen_mod.rs": "pub fn generated() {}",
      "src/cfg_gen.rs": "pub fn cfg_generated() {}",
      "tests/default_it.rs": "fn test_entry() {}",
      "custom_tests/spec.rs": "fn spec_entry() {}",
      "benches/perf.rs": "fn bench_entry() {}",
      "examples/default_ex.rs": "fn main() {}",
      "demos/sample.rs": "fn main() {}",
    }, {
      moduleKinds: [
        { glob: "src/gen_mod.rs", kind: "generated" },
        { glob: "src/cfg_gen.rs", kind: "generated" },
      ],
    });

    const kindOf = (file: string) => engine.query().files(file).one().subkind;
    expect(kindOf("src/lib.rs")).toBe("production");
    expect(kindOf("src/gen_mod.rs")).toBe("generated");
    expect(kindOf("src/cfg_gen.rs")).toBe("generated");
    expect(kindOf("tests/default_it.rs")).toBe("test");
    expect(kindOf("custom_tests/spec.rs")).toBe("test");
    expect(kindOf("benches/perf.rs")).toBe("test");
    expect(kindOf("examples/default_ex.rs")).toBe("example");
    expect(kindOf("demos/sample.rs")).toBe("example");
  });

  it("collects external Cargo dependencies with package renames, features, and default/external query separation", () => {
    const files = {
      "Cargo.toml": [
        "[workspace]",
        "members = [\"crates/core_pkg\", \"crates/app_pkg\"]",
        "[workspace.dependencies]",
        "json_alias = { package = \"serde-json\", version = \"1\" }",
      ].join("\n"),
      "crates/core_pkg/Cargo.toml": "[package]\nname = \"core_pkg\"\nversion = \"0.1.0\"\n",
      "crates/core_pkg/src/lib.rs": "pub struct Core;",
      "crates/app_pkg/Cargo.toml": [
        "[package]",
        "name = \"app_pkg\"",
        "version = \"0.1.0\"",
        "[dependencies]",
        "core_pkg = { path = \"../core_pkg\" }",
        "json_alias = { workspace = true, optional = true }",
        "[target.'cfg(unix)'.dev-dependencies]",
        "nix-sys = \"0.2\"",
        "[features]",
        "json = [\"dep:json_alias\"]",
      ].join("\n"),
      "crates/app_pkg/src/lib.rs": "pub fn run() {}",
    };
    const cargo = buildRustCargoFacts(new SnapshotFileSystem(snapshotFromFiles(files)))!;
    expect(cargo.dependencies.map(({ from, to }) => [from, to])).toEqual([["app_pkg", "core_pkg"]]);
    expect(cargo.externalDependencies).toEqual([
      { alias: "json_alias", file: "crates/app_pkg/Cargo.toml", from: "app_pkg", fromManifest: "crates/app_pkg/Cargo.toml",
        kind: "normal", line: 6, optional: { features: ["json"] }, packageName: "serde-json" },
      { alias: "nix_sys", file: "crates/app_pkg/Cargo.toml", from: "app_pkg", fromManifest: "crates/app_pkg/Cargo.toml",
        kind: "dev", line: 8, packageName: "nix-sys", platform: "cfg(unix)" },
    ]);

    const engine = openRust(files);
    const externals = engine.graph.entities("package").filter(({ subkind }) => subkind === "external");
    expect(externals.map(({ attrs, location, name }) => [name, location, attrs])).toEqual([
      ["serde-json", { column: 1, file: "<external>", line: 1 }, { declaredIn: "crates/app_pkg/Cargo.toml", external: true, packageName: "serde-json" }],
      ["nix-sys", { column: 1, file: "<external>", line: 1 }, { declaredIn: "crates/app_pkg/Cargo.toml", external: true, packageName: "nix-sys" }],
    ]);
    expect(engine.query().files({ crate: "app_pkg" }).dependencies().all().items.map(({ name }) => name)).toEqual(["core_pkg"]);
    const extQuery = engine.query().files({ crate: "app_pkg" }).dependencies({ external: true }).inspect();
    expect(extQuery.result.items.map(({ name }) => name)).toEqual(["nix-sys", "serde-json"]);
    expect(extQuery.touched.relations.map(({ attrs, external, location }) => [attrs?.targetName, attrs?.features, attrs?.platform, external, location.line])).toEqual([
      ["serde-json", "json", undefined, true, 6],
      ["nix-sys", undefined, "cfg(unix)", true, 8],
    ]);
  });

  it("anchors use_tree leaves at leaf identifier, alias target, and glob star columns", () => {
    const engine = openRust({
      "Cargo.toml": "[package]\nname = \"leaf_cols\"\nversion = \"0.1.0\"\n",
      "src/lib.rs": [
        "pub mod sub;",
        "use crate::sub::One;",
        "use crate::sub::One as AliasOne;",
        "use crate::sub::{One as BracedAlias, *};",
        "use crate::sub::*;",
        "use crate::sub::self;",
      ].join("\n"),
      "src/sub.rs": "pub struct One;",
    });
    const uses = engine.query().files("src/lib.rs").sites({ kind: "use" }).all().items;
    const cols = uses.map(({ location, text }) => [location.line, location.column, text]);
    expect(cols).toEqual([
      [2, "use crate::sub::".length + 1, "crate::sub::One"],
      [3, "use crate::sub::".length + 1, "crate::sub::One"],
      [4, "use crate::sub::{".length + 1, "crate::sub::One"],
      [4, "use crate::sub::{One as BracedAlias, ".length + 1, "crate::sub::*"],
      [5, "use crate::sub::".length + 1, "crate::sub::*"],
      [6, "use crate::sub::".length + 1, "crate::sub::self"],
    ]);
  });
});
