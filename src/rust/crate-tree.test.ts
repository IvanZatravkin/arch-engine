import { beforeAll, describe, expect, it } from "@jest/globals";

import { loadParser } from "../engine/navigation.fixture";
import { collectRustCrateTree } from "./crate-tree";
import { cachedRustParser, type RustParser } from "./syntax";

let parser: RustParser;

beforeAll(async () => { parser = await loadParser(); });

const tree = (files: Readonly<Record<string, string>>) => collectRustCrateTree(files, Object.keys(files), parser);

describe("Rust crate tree", () => {
  it("reuses source parses across crate trees without reusing the first tree's file path", () => {
    const manifest = "[package]\nname = \"app\"\nversion = \"0.1.0\"\n";
    const sharedSource = "pub fn shared() {}";
    let parseCount = 0;
    let deleteCount = 0;
    const cached = cachedRustParser({
      parse(source) {
        parseCount += 1;
        const tree = parser.parse(source);
        if (tree === null) return null;
        return { rootNode: tree.rootNode, delete() { deleteCount += 1; tree.delete?.(); } };
      },
    });
    const revisions: Record<string, string>[] = [
      { "Cargo.toml": manifest, "src/lib.rs": "pub mod old;", "src/old.rs": sharedSource },
      { "Cargo.toml": manifest, "src/lib.rs": "pub mod fresh;", "src/fresh.rs": sharedSource },
    ];
    const moduleFiles: string[][] = [];
    try {
      for (const files of revisions) {
        const result = collectRustCrateTree(files, Object.keys(files), cached);
        moduleFiles.push(result.modules.map(({ file }) => file).sort());
      }
    } finally {
      cached.dispose();
    }

    expect(moduleFiles).toEqual([["src/lib.rs", "src/old.rs"], ["src/fresh.rs", "src/lib.rs"]]);
    expect(parseCount).toBe(3);
    expect(deleteCount).toBe(3);
  });

  it("collects every workspace and a standalone crate with inherited dependencies", () => {
    const result = tree({
      "one/Cargo.toml": "[workspace]\nmembers = [\".\"]\n[package]\nname = \"one\"\nversion = \"0.1.0\"\n[workspace.dependencies]\nremote = \"1.2\"\n[dependencies]\nremote.workspace = true\n",
      "one/src/lib.rs": "pub fn one() {}",
      "two/Cargo.toml": "[workspace]\nmembers = []\n[package]\nname = \"two\"\nversion = \"0.1.0\"\n",
      "two/src/lib.rs": "pub fn two() {}",
      "standalone/Cargo.toml": "[package]\nname = \"solo\"\nversion = \"0.1.0\"\n",
      "standalone/src/lib.rs": "pub fn solo() {}",
    });
    expect(result.crates.map(({ id }) => id).sort()).toEqual(["one", "solo", "two"]);
    expect(result.workspaces).toEqual([
      { manifest: "one/Cargo.toml", members: ["."] },
      { manifest: "two/Cargo.toml", members: [] },
    ]);
    expect(result.crates.find(({ id }) => id === "one")?.external).toBe(1);
  });

  it("follows a path module and resolves its use edge", () => {
    const result = tree({
      "Cargo.toml": "[workspace]\nmembers = [\".\"]\n[package]\nname = \"app\"\nversion = \"0.1.0\"\n",
      "src/lib.rs": "#[path = \"other/impl.rs\"] pub mod imp;\nuse crate::imp::Found;",
      "src/other/impl.rs": "pub struct Found;",
    });
    expect(result.modules.map(({ id }) => id)).toContain("app::imp");
    expect(result.uses).toContainEqual(expect.objectContaining({
      from: "app", fromCrate: "app", to: "app::imp", toCrate: "app", path: "crate::imp::Found",
    }));
    expect(result.limits.some(({ kind, detail }) => kind === "unsupported-module" && detail.includes("#[path"))).toBe(false);
  });

  it("records inline cfg modules, same-file uses, macro limits and unverified glob re-exports", () => {
    const result = tree({
      "Cargo.toml": "[workspace]\nmembers = [\".\"]\n[package]\nname = \"tree\"\nversion = \"0.1.0\"\n",
      "src/lib.rs": [
        "#[cfg(feature = \"optional\")]", "pub mod optional { pub struct Inner; }",
        "pub mod same_file { pub struct Thing; }",
        "pub mod user { use super::same_file::Thing; }",
        "pub mod opaque { pub use same_file::*; }",
        "pub mod opaque_user { use super::opaque::Thing; }",
        "include!(\"generated.rs\");",
        "macro_items! { pub mod made; }",
      ].join("\n"),
      "src/generated.rs": "pub struct Generated;",
    });
    expect(result.modules).toContainEqual(expect.objectContaining({
      id: "tree::optional", kind: "inline", cfg: "cfg(feature = \"optional\")", file: "src/lib.rs",
    }));
    expect(result.uses).toContainEqual(expect.objectContaining({
      from: "tree::user", to: "tree::same_file", path: "super::same_file::Thing",
    }));
    expect(result.limits.some(({ kind }) => kind === "cfg-module")).toBe(true);
    expect(result.limits.some(({ kind, detail }) => kind === "macro-module" && detail.includes("generated.rs"))).toBe(true);
    expect(result.limits.some(({ kind, detail }) => kind === "macro-module" && detail.includes("generate mod or use"))).toBe(true);
    expect(result.limits.some(({ kind }) => kind === "use-unverified")).toBe(true);
  });

  it("uses package names rather than disambiguated IDs when resolving crate paths", () => {
    const result = tree({
      "a/Cargo.toml": "[package]\nname = \"foo\"\nversion = \"0.1.0\"\n[workspace]\nmembers = []\n",
      "a/src/lib.rs": "pub mod child;\nuse foo::child::Thing;",
      "a/src/child.rs": "pub struct Thing;",
      "b/Cargo.toml": "[package]\nname = \"foo\"\nversion = \"0.1.0\"\n[workspace]\nmembers = []\n",
      "b/src/lib.rs": "pub mod child;\nuse foo::child::Thing;",
      "b/src/child.rs": "pub struct Thing;",
    });
    expect(result.crates.map(({ id }) => id).sort()).toEqual(["foo@a", "foo@b"]);
    expect(result.uses.filter(({ path }) => path === "foo::child::Thing").map(({ fromCrate, toCrate, to }) => [fromCrate, toCrate, to]).sort())
      .toEqual([["foo@a", "foo@a", "foo@a::child"], ["foo@b", "foo@b", "foo@b::child"]]);
  });

  it("records a crate edge for a use of a dependency whose root was not captured", () => {
    const result = tree({
      "Cargo.toml": "[workspace]\nmembers = [\"crates/app\", \"crates/leaf\"]\n",
      "crates/app/Cargo.toml": "[package]\nname = \"app\"\nversion = \"0.1.0\"\n[dependencies]\nleaf = { path = \"../leaf\" }\n",
      "crates/app/src/lib.rs": "#[cfg(unix)] pub use leaf::Vec2;\nuse ::leaf::Vec2 as Other;",
      "crates/leaf/Cargo.toml": "[package]\nname = \"leaf\"\nversion = \"0.1.0\"\n",
    });
    const edge = { from: "app", fromCrate: "app", to: "leaf", toCrate: "leaf" };
    expect(result.uses).toEqual([
      { ...edge, path: "leaf::Vec2", pub: true, cfg: "cfg(unix)", anchor: { file: "crates/app/src/lib.rs", line: 1 } },
      { ...edge, path: "::leaf::Vec2", anchor: { file: "crates/app/src/lib.rs", line: 2 } },
    ]);
    expect(result.limits.filter(({ kind }) => kind === "use-unresolved")).toEqual([]);
  });

  it("names the cfg condition when a use reaches a cfg module with no source file", () => {
    const result = tree({
      "Cargo.toml": "[package]\nname = \"app\"\nversion = \"0.1.0\"\n",
      "src/lib.rs": "#[cfg(feature = \"extra\")] mod opt_only;\nuse crate::opt_only::Opt;",
    });
    expect(result.limits).toContainEqual(expect.objectContaining({
      kind: "use-unresolved", detail: expect.stringMatching(/crate::opt_only::Opt.*cfg-module: #\[cfg\(feature = "extra"\)\] on mod opt_only/u),
    }));
  });

  it("resolves 4-hop pub use chains and #[path] on inline mod blocks", () => {
    const result = tree({
      "Cargo.toml": "[package]\nname = \"deep_pkg\"\nversion = \"0.1.0\"\n[lib]\npath = \"src/roots/entry.rs\"\n",
      "src/roots/entry.rs": "#[path = \"../shared\"]\npub mod shared { pub mod leaf; }\npub mod t1;\npub mod t2;\npub mod t3;\npub mod app;\n",
      "src/shared/leaf.rs": "pub struct SharedLeaf;\n",
      "src/roots/t1.rs": "pub use crate::shared::leaf::SharedLeaf;\n",
      "src/roots/t2.rs": "pub use super::t1::SharedLeaf;\n",
      "src/roots/t3.rs": "pub use crate::t2::SharedLeaf;\n",
      "src/roots/app.rs": "use crate::t3::SharedLeaf;\n",
    });
    expect(result.limits.filter(({ kind }) => kind === "module-missing" || kind === "unreachable-file" || kind === "use-unresolved")).toEqual([]);
    expect(result.modules.map(({ id }) => id)).toContain("deep_pkg::shared::leaf");
    expect(result.uses).toContainEqual(expect.objectContaining({
      from: "deep_pkg::app", to: "deep_pkg::t3", path: "crate::t3::SharedLeaf",
    }));
  });

  it("keeps a file child under its inline module when that child sorts later", () => {
    const result = tree({
      "Cargo.toml": "[workspace]\nmembers = [\".\"]\n[package]\nname = \"app\"\nversion = \"0.1.0\"\n",
      "src/lib.rs": "pub mod rest;",
      "src/rest.rs": "pub mod utils { pub mod helper_process; pub mod helper_process_test; }",
      "src/rest/utils/helper_process.rs": "pub fn helper_output() {}",
      "src/rest/utils/helper_process_test.rs": "use super::helper_process::helper_output;\nfn test() { helper_output(); }",
    });

    expect(result.uses).toContainEqual({
      from: "app::rest::utils::helper_process_test",
      fromCrate: "app",
      to: "app::rest::utils::helper_process",
      toCrate: "app",
      path: "super::helper_process::helper_output",
      anchor: { file: "src/rest/utils/helper_process_test.rs", line: 1 },
    });
  });
});
