import { describe, expect, it } from "@jest/globals";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { parseFlags } from "../cli/args";
import { INPUT_FLAGS, openInput } from "../cli/input";
import { clearStoreCache, createMemoryStoreCache, openEngine, type Engine, type EngineProvider } from "../engine";
import { createSnapshot, snapshotFromFiles } from "../snapshot";

import { createNagaOnlyWgslParser } from "./bridge";
import { wgsl, type WgslProviderOptions } from "./provider";

const nagaParser = createNagaOnlyWgslParser(
  fs.readFileSync(`${__dirname}/naga_bridge.wasm`),
  "u6-wesl-naga-30.0.2",
);

const openWesl = (files: Readonly<Record<string, string>>, options?: Omit<WgslProviderOptions, "parser">): Engine =>
  openEngine(snapshotFromFiles(files), { cache: false, providers: [wgsl({ parser: nagaParser, ...options })] });

const openSnap = (snapshot: ReturnType<typeof createSnapshot>, options?: Omit<WgslProviderOptions, "parser">): Engine =>
  openEngine(snapshot, { cache: false, providers: [wgsl({ parser: nagaParser, ...options })] });

describe("WESL import resolution", () => {
  it("resolves package:: imports via wesl.toml forms, extensions, grouped spans, comments, and @if", () => {
    const basic = openWesl({
      "wesl.toml": "root = \"shaders\"\n",
      "shaders/entry.wesl": [
        "// import package::comment_line;",
        "/* outer /* import package::comment_nested; */ import package::comment_after; */",
        "import package::helper;",
        "@if(USE_LEGACY) import package::legacy;",
        "fn main() { import package::in_body; }",
      ].join("\n"),
      "shaders/helper.wesl": "fn helper() {}",
      "shaders/legacy.wgsl": "fn legacy() {}",
    });
    const entrySites = basic.query().files("shaders/entry.wesl").sites({ kind: "import" });
    const entryImports = entrySites.imports();
    const entryTargets = entrySites.targets({ kind: "imports" });
    expect([entrySites.expect(2).ok, entrySites.expect(2).limits]).toEqual([true, []]);
    expect([entryImports.expect(2).ok, entryImports.expect(2).limits]).toEqual([true, []]);
    expect(entryImports.all().items.map(({ location }) => location.file)).toEqual([
      "shaders/helper.wesl", "shaders/legacy.wgsl",
    ]);
    expect(entryTargets.all().items.map(({ location }) => location.file)).toEqual([
      "shaders/helper.wesl", "shaders/legacy.wgsl",
    ]);
    expect(basic.fromJSON(entryImports.toString()).inspect()).toEqual(entryImports.inspect());

    const grouped = openWesl({
      "wesl.toml": "root = \"src/wgsl\"\n",
      "src/wgsl/app.wesl": "import package::util::{alpha, beta as b};\n",
      "src/wgsl/util.wesl": "fn alpha() {}\nfn beta() {}\n",
    });
    const appSites = grouped.query().files("src/wgsl/app.wesl").sites({ kind: "import" });
    const appSiteItems = appSites.all().items;
    expect(appSiteItems).toHaveLength(2);
    expect(new Set(appSiteItems.map(({ location: { line, column, endColumn } }) => `${line}:${column}:${endColumn}`)).size).toBe(2);
    for (const site of appSiteItems) {
      expect(site.attrs).toMatchObject({ importKind: "import", resolution: "local", resolved: true, targetFile: "src/wgsl/util.wesl" });
    }
    expect(appSites.imports().expect(1).ok).toBe(true);
    const inspected = appSites.targets({ kind: "imports" }).inspect();
    expect(inspected.result.items.map(({ location }) => location.file)).toEqual(["src/wgsl/util.wesl"]);
    expect(inspected.touched.relations.map(({ kind }) => kind)).toEqual(["imports", "imports"]);
    expect(new Set(inspected.touched.relations.map(({ site }) => site)).size).toBe(2);
    expect(inspected.touched.relations[0]?.attrs).toMatchObject({
      importKind: "import", targetFile: "src/wgsl/util.wesl", typeOnly: false,
    });

    const defaultShaders = openWesl({
      "pkg/wesl.toml": "edition = \"unstable_2025_1\"\n",
      "pkg/shaders/main.wesl": "import package::util;\n",
      "pkg/shaders/util.wesl": "fn util() {}",
      "pkg/shaders/bad.wesl": "import package::shaders::util;\n",
    });
    const mainImports = defaultShaders.query().files("pkg/shaders/main.wesl").sites({ kind: "import" }).imports();
    expect([mainImports.expect(1).ok, mainImports.expect(1).limits]).toEqual([true, []]);
    expect(mainImports.one().location.file).toBe("pkg/shaders/util.wesl");

    const badSite = defaultShaders.query().files("pkg/shaders/bad.wesl").sites({ kind: "import" });
    const badImports = badSite.imports().expect(0);
    expect(badImports.ok).toBe(false);
    expect(badImports.limits.some(({ kind }) => kind === "unresolved-import")).toBe(true);
    expect(badSite.all().items[0]?.attrs).toMatchObject({ resolution: "unresolved", resolved: false });
  });

  it("resolves wildcard glob imports to targetFile without parse-error while failing closed on bare import *", () => {
    const globs = openWesl({
      "wesl.toml": "root = \"src/wgsl\"\n",
      "src/wgsl/glob.wesl": "import package::util::*;\n",
      "src/wgsl/glob_group.wesl": "import package::util::{alpha, *};\n",
      "src/wgsl/util.wesl": "fn alpha() {}\n",
      "src/wgsl/bare_glob.wesl": "import *;\n",
    });

    const globSites = globs.query().files("src/wgsl/glob.wesl").sites({ kind: "import" });
    expect([globSites.expect(1).ok, globSites.expect(1).limits]).toEqual([true, []]);
    expect(globSites.one().attrs).toMatchObject({ resolution: "local", resolved: true, targetFile: "src/wgsl/util.wesl" });

    const groupSites = globs.query().files("src/wgsl/glob_group.wesl").sites({ kind: "import" });
    const groupResult = groupSites.all();
    expect(groupResult.limits.some(({ kind }) => kind === "parse-error")).toBe(false);
    expect(groupResult.items).toHaveLength(2);
    for (const site of groupResult.items) {
      expect(site.attrs).toMatchObject({ resolution: "local", resolved: true, targetFile: "src/wgsl/util.wesl" });
    }
    expect([groupSites.imports().expect(1).ok, groupSites.imports().expect(1).limits]).toEqual([true, []]);

    const bareSites = globs.query().files("src/wgsl/bare_glob.wesl").sites({ kind: "import" });
    expect([bareSites.expect(0).ok, bareSites.expect(0).limits.some(({ kind }) => kind === "parse-error")]).toEqual([false, true]);
    expect([bareSites.imports().expect(0).ok, bareSites.imports().expect(0).limits.some(({ kind }) => kind === "parse-error")]).toEqual([false, true]);
  });

  it("distinguishes qualified module uses from direct item uses when both shader paths exist", () => {
    const engine = openWesl({
      "wesl.toml": "root = \"shaders\"",
      "shaders/main.wesl": [
        "import package::util::math;",
        "import super::util::scale as times;",
        "import self::util::math as local_math;",
        "fn wrapper(x: f32) -> f32 { return math::multiply(x) + times(x) + local_math /* path */ ::multiply(x); }",
      ].join("\n"),
      "shaders/util.wesl": "fn scale(x: f32) -> f32 { return x * 3.0; }",
      "shaders/util/math.wesl": "fn multiply(x: f32) -> f32 { return x * 2.0; }",
      "shaders/util/scale.wesl": "fn unrelated() {}",
      "shaders/main/util.wesl": "fn unrelated() {}",
      "shaders/main/util/math.wesl": "fn multiply(x: f32) -> f32 { return x * 4.0; }",
    });
    const main = engine.query().files("shaders/main.wesl");
    const sites = main.sites({ kind: "import" });
    const targets = sites.imports().all();
    expect(targets.limits).toEqual([]);
    expect(targets.items.map(({ location }) => location.file).sort()).toEqual([
      "shaders/main/util/math.wesl", "shaders/util.wesl", "shaders/util/math.wesl",
    ]);
    expect(Object.fromEntries(sites.all().items.map(({ attrs }) => [attrs?.targetPath, attrs?.targetFile]))).toEqual({
      "package::util::math": "shaders/util/math.wesl",
      "super::util::scale": "shaders/util.wesl",
      "self::util::math": "shaders/main/util/math.wesl",
    });
    expect(main.declarations().where({ attrs: { canonicalKind: "naga-ir" } }).one().name).toBe("wrapper");
  });

  it("resolves super::, super::super::, and self:: while failing closed on root escape and bare external paths", () => {
    const engine = openWesl({
      "wesl.toml": "root = \"shaders\"\n",
      "shaders/a/b/clean.wesl": "import super::sib;\nimport super::super::anc;\nimport self::leaf;\n",
      "shaders/a/b/sib.wesl": "fn sib() {}",
      "shaders/a/anc.wesl": "fn anc() {}",
      "shaders/a/b/clean/leaf.wesl": "fn leaf() {}",
      "shaders/top_escape.wesl": "import super::super::out;\n",
      "out.wesl": "fn out() {}",
      "shaders/ext.wesl": "import pkg::foo;\n",
    });

    const clean = engine.query().files("shaders/a/b/clean.wesl").sites({ kind: "import" }).imports();
    expect([clean.expect(3).ok, clean.expect(3).limits]).toEqual([true, []]);
    expect(clean.all().items.map(({ location }) => location.file)).toEqual([
      "shaders/a/anc.wesl", "shaders/a/b/clean/leaf.wesl", "shaders/a/b/sib.wesl",
    ]);

    for (const badFile of ["shaders/top_escape.wesl", "shaders/ext.wesl"] as const) {
      const siteQuery = engine.query().files(badFile).sites({ kind: "import" });
      const importQuery = siteQuery.imports().expect(0);
      expect(importQuery.ok).toBe(false);
      expect(importQuery.limits.some(({ kind }) => kind === "unresolved-import")).toBe(true);
      expect(siteQuery.all().items[0]?.attrs).toMatchObject({ resolution: "unresolved", resolved: false });
    }
  });

  it("supports options.weslRoot without wesl.toml and isolates store cache across weslRoot", () => {
    clearStoreCache();
    const cache = createMemoryStoreCache();
    const snapshot = snapshotFromFiles({
      "alt/main.wesl": "import package::helper;\n",
      "alt/helper.wesl": "fn helper() {}",
      "shaders/main.wesl": "import package::helper;\n",
      "shaders/helper.wesl": "fn helper() {}",
    });
    let collections = 0;
    const wrap = (options: Omit<WgslProviderOptions, "parser">): EngineProvider => {
      const base = wgsl({ parser: nagaParser, ...options });
      return { ...base, collect: (files) => { collections += 1; return base.collect(files); } };
    };

    const altProvider = wrap({ weslRoot: "alt" });
    const shadersProvider = wrap({ weslRoot: "shaders" });
    expect(altProvider.configKey).not.toBe(shadersProvider.configKey);
    expect(altProvider.configKey).not.toBe(wgsl({ parser: nagaParser }).configKey);

    const altImports = openEngine(snapshot, { cache, providers: [altProvider] })
      .query().files("alt/main.wesl").sites({ kind: "import" }).imports();
    expect([altImports.expect(1).ok, altImports.expect(1).limits]).toEqual([true, []]);
    expect(altImports.one().location.file).toBe("alt/helper.wesl");

    clearStoreCache();
    const shadersImports = openEngine(snapshot, { cache, providers: [shadersProvider] })
      .query().files("shaders/main.wesl").sites({ kind: "import" }).imports();
    expect([shadersImports.expect(1).ok, shadersImports.expect(1).limits]).toEqual([true, []]);
    expect(shadersImports.one().location.file).toBe("shaders/helper.wesl");

    clearStoreCache();
    expect(openEngine(snapshot, { cache, providers: [shadersProvider] })
      .query().files("shaders/main.wesl").sites({ kind: "import" }).imports().one().location.file).toBe("shaders/helper.wesl");
    expect(collections).toBe(2);
  });

  it("fails closed on missing root, uncaptured target or wesl.toml, malformed wesl.toml, and malformed import", () => {
    const missingRoot = openWesl({
      "shaders/a.wesl": "import package::helper;\n",
      "shaders/helper.wesl": "fn helper() {}",
      "src/helper.wesl": "fn helper() {}",
    });
    const missingSite = missingRoot.query().files("shaders/a.wesl").sites({ kind: "import" });
    expect(missingSite.imports().expect(0).ok).toBe(false);
    expect(missingSite.targets({ kind: "imports" }).expect(0).ok).toBe(false);
    expect(missingSite.all().items[0]?.attrs).toMatchObject({ resolution: "unresolved", resolved: false });

    const uncapturedTarget = openSnap(createSnapshot({
      files: { "wesl.toml": "root = \"shaders\"\n", "shaders/a.wesl": "import package::big;\n" },
      label: "uncaptured-wesl-target",
      source: "memory",
      uncaptured: [{ kind: "file", path: "shaders/big.wesl", reason: "too-large", size: 99 }],
    }));
    const bigImports = uncapturedTarget.query().files("shaders/a.wesl").sites({ kind: "import" }).imports().expect(0);
    expect(bigImports.ok).toBe(false);
    expect(bigImports.limits.some(({ kind, targetFile }) => kind === "uncaptured" && targetFile === "shaders/big.wesl")).toBe(true);

    for (const [kind, reason] of [["symlink", "symlink-not-followed"], ["file", "not-selected"]] as const) {
      const uncapturedManifest = openSnap(createSnapshot({
        files: { "shaders/a.wesl": "import package::helper;\n", "shaders/helper.wesl": "fn helper() {}" },
        label: `uncaptured-manifest-${reason}`,
        source: "memory",
        uncaptured: [{ kind, path: "wesl.toml", reason }],
      }));
      const siteQuery = uncapturedManifest.query().files("shaders/a.wesl").sites({ kind: "import" });
      expect([siteQuery.expect(0).ok, siteQuery.expect(0).limits.some((limit) => limit.kind === "uncaptured")]).toEqual([false, true]);
      expect([siteQuery.imports().expect(0).ok, siteQuery.imports().expect(0).limits.some((limit) => limit.kind === "uncaptured")]).toEqual([false, true]);
    }

    const malformedManifest = openWesl({ "wesl.toml": "[package\nbroken =", "shaders/a.wesl": "import package::helper;\n" });
    const malformedManifestSite = malformedManifest.query().files("shaders/a.wesl").sites({ kind: "import" });
    expect([malformedManifestSite.expect(0).ok, malformedManifestSite.expect(0).limits.some(({ kind }) => kind === "parse-error")]).toEqual([false, true]);
    expect([malformedManifestSite.imports().expect(0).ok, malformedManifestSite.imports().expect(0).limits.some(({ kind }) => kind === "parse-error")]).toEqual([false, true]);

    const malformedImport = openWesl({ "wesl.toml": "root = \"shaders\"\n", "shaders/a.wesl": "import package::;\n" });
    const malformedImportSite = malformedImport.query().files("shaders/a.wesl").sites({ kind: "import" });
    expect([malformedImportSite.expect(0).ok, malformedImportSite.expect(0).limits.some(({ kind }) => kind === "parse-error")]).toEqual([false, true]);
    expect([malformedImportSite.imports().expect(0).ok, malformedImportSite.imports().expect(0).limits.some(({ kind }) => kind === "parse-error")]).toEqual([false, true]);
  });

  it("reports an invalid item import as a compile error through CLI openInput while retaining its import edge", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "u6-wesl-cli-"));
    try {
      fs.mkdirSync(path.join(tempDir, "shaders"), { recursive: true });
      fs.writeFileSync(path.join(tempDir, "wesl.toml"), "root = \"shaders\"\n");
      fs.writeFileSync(path.join(tempDir, "shaders/main.wesl"), "import package::helper;\nfn main() { helper(); }\n");
      fs.writeFileSync(path.join(tempDir, "shaders/helper.wesl"), "fn helper() {}\n");

      const { engine, snapshot } = await openInput(parseFlags(["--dir", tempDir], INPUT_FLAGS, []));
      expect(snapshot.files["wesl.toml"]).toBe("root = \"shaders\"\n");

      const imports = engine.query().files("shaders/main.wesl").sites({ kind: "import" }).imports();
      expect([imports.expect(1).ok, imports.expect(1).limits]).toEqual([true, []]);
      expect(imports.one().location.file).toBe("shaders/helper.wesl");

      const decls = engine.query().files("shaders/main.wesl").declarations();
      for (const query of [decls, decls.where({ attrs: { canonicalKind: "naga-ir" } })]) {
        const result = query.expect(0);
        expect(result.ok).toBe(false);
        expect(result.limits).toEqual([expect.objectContaining({
          kind: "parse-error", provider: "wgsl", detail: expect.stringContaining("WESL compile error"),
        })]);
      }
    } finally {
      fs.rmSync(tempDir, { force: true, recursive: true });
    }
  });
});
