import { beforeAll, describe, expect, it } from "@jest/globals";

import { openEngine, readLimits, rust } from "../engine";
import { loadParser } from "../engine/navigation.fixture";
import { snapshotFromFiles } from "../snapshot";
import type { RustParser } from "./syntax";

let parser: RustParser;

beforeAll(async () => {
  parser = await loadParser();
});

const openRust = (files: Readonly<Record<string, string>>) => openEngine(snapshotFromFiles(files), {
  cache: false,
  providers: [rust({ parser, parserKey: "private-sibling-uses", inlineUsePaths: true })],
});

describe("Rust private sibling imports", () => {
  it.each(["src/river/mod.rs", "src/river.rs"])("resolves private imports from descendants with %s", (parentFile) => {
    const shared = {
      "src/river/calibration.rs": "pub fn calibrate() {}\npub struct Bridge;",
      "src/river/layer.rs": [
        "use super::calibration::{self, Bridge};",
        "use super::calibration::{self as calibration_alias};",
        "#[cfg(test)] mod tests {",
        "  use super::calibration::Bridge;",
        "  fn calls() { super::calibration::calibrate(); super::calibration_alias::calibrate(); }",
        "}",
      ].join("\n"),
      "src/lib.rs": [
        "mod river;",
        "use crate::river::layer::calibration_alias::calibrate as inaccessible;",
        "use crate::river::layer::calibration_alias;",
        "use crate::river::layer::missing::calibrate as missing;",
      ].join("\n"),
    };
    const engine = openRust({
      "Cargo.toml": "[package]\nname = \"fixture\"\nversion = \"0.1.0\"\n",
      ...shared,
      [parentFile]: "mod calibration;\nmod layer;",
    });
    const layerSites = engine.query().files("src/river/layer.rs").sites({ kind: "use" }).all().items;
    const targetNames = new Map(engine.graph.relations(["imports"]).map(({ site, attrs }) => [site, attrs?.targetName]));
    const inlineSites = layerSites.filter(({ attrs }) => attrs?.inlinePath === true);
    expect(inlineSites.map(({ attrs, id }) => [attrs?.targetPath, attrs?.targetFile, targetNames.get(id), attrs?.resolution])).toEqual([
      ["super::calibration::calibrate", "src/river/calibration.rs", "calibrate", "local"],
      ["super::calibration_alias::calibrate", "src/river/calibration.rs", "calibrate", "local"],
    ]);

    const imports = layerSites.filter(({ attrs }) => attrs?.inlinePath !== true);
    expect(imports.map(({ attrs, id }) => [attrs?.targetPath, attrs?.targetFile, targetNames.get(id), attrs?.resolution])).toEqual([
      ["super::calibration::self", "src/river/calibration.rs", undefined, "local"],
      ["super::calibration::Bridge", "src/river/calibration.rs", "Bridge", "local"],
      ["super::calibration::self", "src/river/calibration.rs", undefined, "local"],
      ["super::calibration::Bridge", "src/river/calibration.rs", "Bridge", "local"],
    ]);
    const rootSites = engine.query().files("src/lib.rs").sites({ kind: "use" }).all().items;
    expect(rootSites.filter(({ attrs }) => attrs?.resolution === "unresolved").map(({ attrs }) => attrs?.targetPath)).toEqual([
      "crate::river::layer::calibration_alias::calibrate",
      "crate::river::layer::calibration_alias",
      "crate::river::layer::missing::calibrate",
    ]);
    expect(readLimits(engine, "rust").map(({ kind, location }) => [kind, location?.file, location?.line])).toEqual([
      ["unresolved-use", "src/lib.rs", 2],
      ["unresolved-use", "src/lib.rs", 3],
      ["unresolved-use", "src/lib.rs", 4],
    ]);
  });
});
