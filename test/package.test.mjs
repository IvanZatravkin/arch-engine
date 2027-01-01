import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import test from "node:test";
import v8 from "node:v8";
import zlib from "node:zlib";

import ts from "typescript";
import { Language, Parser } from "web-tree-sitter";

import { collectArchitectureFacts, isSourceFile } from "arch-engine/core";
import * as engineEsm from "arch-engine/engine";
import * as compatEsm from "arch-engine/compat";
import * as gateEsm from "arch-engine/gate";
import * as queryingEsm from "arch-engine/querying";
import * as rulesEsm from "arch-engine/rules";
import * as wgslEsm from "arch-engine/wgsl";
import {
  createPackageSurfaceQuery, createRepositoryTreeQuery, createValueFlowQuery, declaredPackageNames, packageSurfaceExtension,
  packageSurfaceFactsKey, printNode, queryingContractVersion, requireQuerySession,
  styleProvenanceExtension, resolveConsumerTarget, sourceTreeFactsKey, sourceTreeQuery,
} from "arch-engine/querying";
import { createRustSourceTreeQuery, createRustSyntaxQuery, RUST_PARSER_ASSET, rustParserWasmPath, rustSyntaxFactsKey } from "arch-engine/rust";
import { SnapshotFileSystem, captureDirectory, snapshotFromFiles } from "arch-engine/snapshot";
import { withArchitectureFixture } from "arch-engine/testing";

const require = createRequire(import.meta.url);
const engineCommon = require("arch-engine/engine");
const compatCommon = require("arch-engine/compat");
const common = require("arch-engine/querying");
const coreCommon = require("arch-engine/core");

test("compat and rules entrypoints share their public implementations across module formats", () => {
  assert.equal(compatEsm.runArchitecture, coreCommon.runArchitecture);
  assert.equal(compatCommon.runArchitecture, coreCommon.runArchitecture);
  assert.equal(compatEsm.formatFindings, require("arch-engine/reporting").formatFindings);
  assert.equal(compatCommon.createRustSyntaxQuery, require("arch-engine/rust").createRustSyntaxQuery);
  assert.equal(rulesEsm.fileLinesFindings, require("arch-engine/rules").fileLinesFindings);
  assert.equal(rulesEsm.hierarchyFindings, require("arch-engine/rules").hierarchyFindings);
});

test("public core source predicate is shared across module formats", () => {
  assert.equal(coreCommon.isSourceFile, isSourceFile);
  for (const file of ["src/a.ts", "src/a.mts", "src/a.js", "src/a.cjs"]) assert.equal(isSourceFile(file), true);
  for (const file of ["src/a.d.ts", "src/a.rs", "src/a.txt"]) assert.equal(isSourceFile(file), false);
});

test("engine ESM and CJS entrypoints share language registry and tree-sitter exports", () => {
  assert.equal(engineEsm.LANGUAGE_REGISTRY, engineCommon.LANGUAGE_REGISTRY);
  assert.equal(engineEsm.TREE_SITTER_TABLES, engineCommon.TREE_SITTER_TABLES);
  assert.equal(engineEsm.getTreeSitterTable, engineCommon.getTreeSitterTable);
  assert.equal(engineEsm.loadTreeSitterLanguage, engineCommon.loadTreeSitterLanguage);
  assert.equal(engineEsm.createTreeSitterProvider, engineCommon.createTreeSitterProvider);
  assert.equal(engineEsm.grammarWasmPath, engineCommon.grammarWasmPath);
  assert.deepEqual(Object.keys(engineEsm.TREE_SITTER_TABLES).sort(), ["go", "python", "ruby"]);
});

test("mixed module formats share query identity and collect real typed alias/CommonJS facts", () => {
  assert.equal(sourceTreeQuery, common.sourceTreeQuery);
  assert.equal(styleProvenanceExtension, common.styleProvenanceExtension);
  assert.equal(declaredPackageNames, common.declaredPackageNames);
  assert.equal(resolveConsumerTarget, common.resolveConsumerTarget);
  assert.equal(createPackageSurfaceQuery, common.createPackageSurfaceQuery);
  assert.equal(packageSurfaceExtension, common.packageSurfaceExtension);
  assert.equal(packageSurfaceFactsKey, common.packageSurfaceFactsKey);
  withArchitectureFixture({
    "src/value.ts": "export class Value {}",
    "src/consumer.ts": "import { Value } from \"@/value\"; export class Consumer extends Value {} const key = 'computed' as const; const local = 3; export const map = Object.freeze({ 'quoted': Value, [key]: Value, Value, local });",
    "src/common.cjs": "const value = require(\"./value\"); exports.value = value;",
  }, ({ rootDirectory }) => {
    const model = collectArchitectureFacts(rootDirectory, {
      compilerOptions: { allowJs: true, checkJs: false },
      layers: [{ name: "source", path: "src" }], moduleKind: () => "production",
      queries: [common.sourceTreeQuery], rules: [() => []],
      sourceGlobs: ["src/*.{ts,cjs}"], sourceRoots: ["src"], tsConfigFilePath: "tsconfig.json",
    });
    assert.equal(model.files.length, 3);
    assert.deepEqual(model.moduleEdges.toArray().map(({ consumer, target, kind }) => ({ consumer, target, kind })), [
      { consumer: "src/common.cjs", target: "src/value.ts", kind: "require" },
      { consumer: "src/consumer.ts", target: "src/value.ts", kind: "import" },
    ]);
    assert.deepEqual(model.inheritance.toArray().map(({ derived, base, resolved }) => ({ derived, base, resolved })), [{
      derived: { filePath: "src/consumer.ts", kind: "class", name: "Consumer" },
      base: { filePath: "src/value.ts", kind: "class", name: "Value" }, resolved: true,
    }]);
    assert.equal(model.facts.read(sourceTreeFactsKey).length, 1);
    const map = model.objectMaps.toArray().find(({ name }) => name === "map");
    assert.deepEqual(map.entries.map(({ key, target, value }) => ({ key, target, value })), [
      { key: "quoted", target: { filePath: "src/value.ts", kind: "class", name: "Value" }, value: undefined },
      { key: "computed", target: { filePath: "src/value.ts", kind: "class", name: "Value" }, value: undefined },
      { key: "Value", target: { filePath: "src/value.ts", kind: "class", name: "Value" }, value: undefined },
      { key: "local", target: { filePath: "src/consumer.ts", kind: "variable", name: "local" }, value: 3 },
    ]);
  });
});

test("typed extensions use the same v2 session from CommonJS and ESM", () => {
  assert.equal(queryingContractVersion, 2);
  assert.equal(common.queryingContractVersion, queryingContractVersion);
  assert.equal(common.requireQuerySession, requireQuerySession);
  assert.equal(common.printNode, printNode);
  assert.equal(engineEsm.withTypeScriptScope, engineCommon.withTypeScriptScope);
  for (const api of [common, queryingEsm]) {
    for (const key of ["requireQueryProject", "legacyQueryContext", "legacyTypeScriptCollection",
      "loadQueryProject", "registerQuerySources", "snapshotFileSystemHost"]) {
      assert.equal(key in api, false, key);
    }
  }
  const identity = engineEsm.compilerIdentity();
  assert.match(identity, /^typescript\/7\.1\.2:/u);
  assert.doesNotMatch(identity, /ts-morph|typescript\/6\./u);
  let printSavedNode;
  const key = common.defineFactKey("native-extension");
  const snapshot = snapshotFromFiles({
    "tsconfig.json": "{}",
    "src/value.ts": "export const value = 1;",
    "src/main.ts": "import { value } from './value'; export const result = value;",
  });
  const engine = engineCommon.openEngine(snapshot, {
    providers: [engineEsm.typescript({ mode: "review", extensions: [{
      key,
      collect(context) {
        const session = requireQuerySession(context);
        assert.equal(context.typescript.session, session);
        assert.equal("project" in context, false);
        assert.equal("compiler" in context.typescript, false);
        const source = session.sourceFor("src/main.ts");
        assert.equal(context.typescript.sourceFor(source.fileName), source);
        const statement = source.statements[0];
        assert.ok(session.ast.isImportDeclaration(statement));
        assert.match(common.printNode(session, statement), /import \{ value \} from ['"]\.\/value['"]/u);
        printSavedNode = (owner = session) => printNode(owner, statement);
        const [module] = session.moduleSymbols([session.sourceFor("src/value.ts")]);
        const [exports] = session.exportsOfModules([module]);
        assert.deepEqual(exports.map((symbol) => symbol.name), ["value"]);
        const [[declaration]] = session.symbolDeclarations(exports);
        assert.equal(session.positionOf(declaration).file, "src/value.ts");
        const request = { session, files: context.files, consumer: "src/main.ts", specifier: statement.moduleSpecifier };
        assert.throws(() => resolveConsumerTarget({ ...request, consumer: "src/value.ts" }), /does not belong/u);
        assert.throws(() => common.resolveConsumerTarget({
          ...request, files: new SnapshotFileSystem(context.files.snapshot),
        }), /session's snapshot/u);
        const target = session.resolutionOf(statement.moduleSpecifier);
        return [{ state: target.state, file: target.file }];
      },
    }] })],
  });
  assert.deepEqual(engine.facts(key), [{ state: "internal", file: "src/value.ts" }]);
  assert.throws(printSavedNode, /session is closed/u);
  engineEsm.withTypeScriptScope(new SnapshotFileSystem(snapshot), {}, ({ query }) => {
    const session = query();
    assert.equal(session, query());
    assert.throws(() => printSavedNode(session), /different query session/u);
  });
});

function importLiterals(session, file) {
  const source = session.sourceFor(file);
  assert.ok(source, file);
  return source.statements.filter(session.ast.isImportDeclaration).map(({ moduleSpecifier }) => {
    assert.ok(session.ast.isStringLiteralLikeNode(moduleSpecifier));
    return moduleSpecifier;
  });
}

test("public target helpers recover resources independently of module edges and query order", () => {
  withArchitectureFixture({
    "src/main.ts": "import './a.frag?raw#part'; import '@/b.vert'; import './c.glsl#part'; import './value';",
    "src/a.frag": "void main() {}", "src/b.vert": "void main() {}", "src/c.glsl": "void main() {}",
    "src/value.ts": "export const value = 1;",
  }, ({ rootDirectory }) => {
    const targets = { key: { id: "literal-targets" }, collect(context) {
      const session = requireQuerySession(context);
      return context.sourceModules.flatMap(({ filePath: consumer }) =>
        importLiterals(session, consumer).map((specifier) => ({
          specifier: specifier.text,
          target: resolveConsumerTarget({ session, consumer, files: context.files, specifier }),
        })));
    } };
    const config = {
      layers: [], moduleKind: () => "production", rules: [() => []],
      sourceGlobs: ["src/**/*.ts"], sourceRoots: ["src"], tsConfigFilePath: "tsconfig.json",
    };
    const expected = [
      ["./a.frag?raw#part", "src/a.frag"], ["@/b.vert", "src/b.vert"],
      ["./c.glsl#part", "src/c.glsl"], ["./value", "src/value.ts"],
    ].map(([specifier, filePath]) => ({ specifier, target: fs.realpathSync(path.join(rootDirectory, filePath)) }));
    for (const queries of [[targets, common.sourceTreeQuery], [sourceTreeQuery, targets]]) {
      const model = collectArchitectureFacts(rootDirectory, { ...config, includeResourceEdges: true, queries });
      assert.deepEqual(model.facts.read(targets.key), expected);
      assert.deepEqual(model.files.toArray().map(({ filePath }) => filePath), ["src/main.ts", "src/value.ts"]);
      assert.deepEqual(model.moduleEdges.toArray().map(({ kind, specifier, target }) => [kind, specifier, target]), [
        ["resource", "./a.frag?raw#part", "src/a.frag"],
        ["resource", "@/b.vert", "src/b.vert"],
        ["resource", "./c.glsl#part", "src/c.glsl"],
        ["import", "./value", "src/value.ts"],
      ]);
    }
    assert.throws(() => collectArchitectureFacts(rootDirectory, {
      ...config, sourceGlobs: [], queries: [targets],
    }), /Typed fact query requires a configured TypeScript project/);
  });
});

test("public resolution preserves manifest classification, unresolved externals and fatal inputs", () => {
  const files = {
    "package.json": JSON.stringify({ dependencies: { dep: "*" }, devDependencies: { "@scope/dev": "*" },
      peerDependencies: { peer: "*" }, optionalDependencies: { optional: "*" } }),
    "src/main.ts": ["./missing.frag", "@/missing.vert", "#missing", "node:fs", "dep/subpath",
      "@scope/dev/subpath", "peer", "optional", "undeclared"].map((name) => `import '${name}';`).join("\n"),
  };
  function resolver(context) {
    const session = common.requireQuerySession(context);
    const consumer = "src/main.ts";
    const literals = new Map(importLiterals(session, consumer).map((node) => [node.text, node]));
    return (name) => common.resolveConsumerTarget({ session, consumer, files: context.files, specifier: literals.get(name) });
  }
  withArchitectureFixture(files, (context) => {
    const declaredPackages = common.declaredPackageNames(context.files);
    assert.deepEqual([...declaredPackages].sort(), ["@scope/dev", "dep", "optional", "peer"]);
    const resolve = resolver(context);
    for (const name of ["./missing.frag", "@/missing.vert", "#missing"]) {
      assert.throws(() => resolve(name), (error) => error.message.includes(`internal import '${name}'`));
    }
    assert.throws(() => resolve(undefined), /unresolved non-literal/);
    assert.equal(resolve("undeclared"), undefined);
    const manifest = path.join(context.rootDirectory, "package.json");
    fs.writeFileSync(manifest, "{");
    assert.throws(() => declaredPackageNames(new SnapshotFileSystem(captureDirectory(context.rootDirectory, "broken"))), SyntaxError);
    fs.unlinkSync(manifest);
    assert.deepEqual([...declaredPackageNames(new SnapshotFileSystem(captureDirectory(context.rootDirectory, "absent")))], []);
  });
  withArchitectureFixture(files, (context) => {
    const resolve = resolver(context);
    for (const name of ["node:fs", "dep/subpath", "@scope/dev/subpath", "peer", "optional"]) {
      assert.equal(resolve(name), undefined);
    }
    assert.throws(() => resolve("undeclared"), /internal import 'undeclared'/);
  }, { compilerOptions: { paths: { "*": ["missing/*"] } } });
});

test("nested tsconfig path-mapped TypeScript and resource facts are identical inside and outside the root", () => {
  withArchitectureFixture({
    "config/tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@/*": ["../src/*"], "asset/*": ["../assets/*"] } } }),
    "src/main.ts": "import { Value } from '@/value'; import 'asset/shader.vert?raw'; export class Main extends Value {}",
    "src/value.ts": "export class Value {}",
    "assets/shader.vert": "void main() {}",
  }, ({ rootDirectory }) => {
    const resources = { key: { id: "resources" }, collect(context) {
      const session = requireQuerySession(context);
      const consumer = "src/main.ts";
      const [, specifier] = importLiterals(session, consumer);
      return [resolveConsumerTarget({ session, consumer, files: context.files, specifier })];
    } };
    const collect = () => collectArchitectureFacts(rootDirectory, {
      layers: [], moduleKind: () => "production", rules: [() => []],
      sourceGlobs: ["src/**/*.ts"], sourceRoots: ["src"], tsConfigFilePath: "config/tsconfig.json",
      includeResourceEdges: true, queries: [sourceTreeQuery, resources],
    });
    const bytes = (model) => JSON.stringify([model.facts.read(sourceTreeFactsKey), model.facts.read(resources.key)]);
    const previous = process.cwd();
    const outside = collect();
    try {
      process.chdir(rootDirectory);
      assert.equal(bytes(collect()), bytes(outside));
    } finally {
      process.chdir(previous);
    }
    const parsed = ts.getParsedCommandLineOfConfigFile(path.join(rootDirectory, "config/tsconfig.json"), {}, {
      ...ts.sys, onUnRecoverableConfigFileDiagnostic: (diagnostic) => assert.fail(String(diagnostic.messageText)),
    });
    const nativeTarget = ts.resolveModuleName("@/value", path.join(rootDirectory, "src/main.ts"), parsed.options, ts.sys)
      .resolvedModule.resolvedFileName;
    assert.equal(path.relative(rootDirectory, nativeTarget), "src/value.ts");
    assert.deepEqual(outside.moduleEdges.toArray().map(({ target }) => path.join(rootDirectory, target)), [
      nativeTarget, path.join(rootDirectory, "assets/shader.vert"),
    ]);
    assert.equal(outside.inheritance.toArray()[0].base?.filePath, "src/value.ts");
    assert.deepEqual(outside.facts.read(resources.key), [fs.realpathSync(path.join(rootDirectory, "assets/shader.vert"))]);
  });
});

test("unresolved imports are recorded by default, retain resolved graph edges and throw under compat.strict", () => {
  withArchitectureFixture({
    "src/main.ts": [
      "import './missing';",
      "export * from '@/missing';",
      "export const load = (name: string) => import(`./${name}`);",
      "import './value';",
      "import 'bare-external';",
    ].join("\n"),
    "src/value.ts": "export const value = 1;",
  }, ({ rootDirectory }) => {
    const config = {
      layers: [], moduleKind: () => "production", rules: [() => []], queries: [sourceTreeQuery],
      sourceGlobs: ["src/**/*.ts"], sourceRoots: ["src"], tsConfigFilePath: "tsconfig.json",
    };
    assert.throws(() => collectArchitectureFacts(rootDirectory, { ...config, compat: { strict: true } }), /internal import '\.\/missing'/);
    const model = collectArchitectureFacts(rootDirectory, config);
    assert.deepEqual(model.facts.read(sourceTreeFactsKey)[0].unresolvedImports, [
      { filePath: "src/main.ts", kind: "import", line: 1, specifier: "./missing", typeOnly: false },
      { filePath: "src/main.ts", kind: "re-export", line: 2, specifier: "@/missing", typeOnly: false },
      { filePath: "src/main.ts", kind: "dynamic-import", line: 3, specifier: "`./${name}`", typeOnly: false },
    ]);
    assert.deepEqual(model.moduleEdges.toArray().map(({ target }) => target), ["src/value.ts"]);
    assert.throws(() => collectArchitectureFacts(rootDirectory, { ...config, tsConfigFilePath: "missing.json" }), /missing\.json/);
  });
});

test("repository-only execution needs no tsconfig and prunes the configured subtree", () => {
  withArchitectureFixture({ "src/a.go": "package main", "src/skip/b.go": "package skip" }, ({ rootDirectory }) => {
    const query = createRepositoryTreeQuery({ id: "tree", include: (file) => file.endsWith(".go"),
      excludeDirectory: (directory) => directory === "src/skip" });
    const model = collectArchitectureFacts(rootDirectory, {
      layers: [], moduleKind: () => "production", queries: [query], rules: [() => []],
      sourceGlobs: [], sourceRoots: ["src"], tsConfigFilePath: "does-not-exist.json",
    });
    assert.equal(model.files.length, 0);
    assert.deepEqual(model.facts.read(query.key), [{
      childDirectories: [], directSelectedFiles: ["src/a.go"], directoryPath: "src", selectedFiles: ["src/a.go"],
    }]);
  });
});

test("CommonJS scope preserves ESM failures and exposes CJS edges only when selected", () => {
  const config = {
    layers: [], moduleKind: () => "production", queries: [sourceTreeQuery], rules: [() => []],
    sourceGlobs: ["src/**/*.ts"], sourceRoots: ["src"], tsConfigFilePath: "tsconfig.json",
  };
  withArchitectureFixture({
    "src/value.ts": "export const value = true;",
    "src/consumer.ts": "import { value } from './value'; const common = require('./value'); export { value, common };",
  }, ({ rootDirectory }) => {
    assert.deepEqual(collectArchitectureFacts(rootDirectory, config).moduleEdges.toArray().map(({ kind }) => kind), ["import", "require"]);
    assert.deepEqual(collectArchitectureFacts(rootDirectory, { ...config, collectCommonJs: false }).moduleEdges.toArray().map(({ kind }) => kind), ["import"]);
  });
  // The non-literal require shape in a downstream shared-entries module is outside the retained ESM scope.
  withArchitectureFixture({ "src/entries.ts": "export const entries = (specifier: string) => Object.keys(require(specifier));" }, ({ rootDirectory }) => {
    assert.throws(() => collectArchitectureFacts(rootDirectory, { ...config, compat: { strict: true } }), /unresolved non-literal/);
    assert.deepEqual(collectArchitectureFacts(rootDirectory, config).facts.read(sourceTreeFactsKey)[0].unresolvedImports, [
      { filePath: "src/entries.ts", kind: "require", line: 1, specifier: "specifier", typeOnly: false },
    ]);
    assert.equal(collectArchitectureFacts(rootDirectory, { ...config, collectCommonJs: false }).files.length, 1);
  });
  withArchitectureFixture({ "src/entries.ts": "export const entries = (specifier: string) => import(specifier);" }, ({ rootDirectory }) => {
    for (const collectCommonJs of [true, false]) {
      assert.throws(() => collectArchitectureFacts(rootDirectory, { ...config, collectCommonJs, compat: { strict: true } }), /unresolved non-literal/);
    }
  });
});

test("the rust entrypoint is one implementation across formats and reads real Rust without a tsconfig", async () => {
  const rust = require("arch-engine/rust");
  assert.equal(rustParserWasmPath, rust.rustParserWasmPath);
  assert.equal(engineCommon.rustParserWasmPath, rustParserWasmPath);
  assert.equal(engineEsm.rustParserWasmPath, rustParserWasmPath);
  assert.equal(engineEsm.RUST_PARSER_ASSET, RUST_PARSER_ASSET);
  assert.deepEqual(RUST_PARSER_ASSET, { file: "tree-sitter-rust.wasm", license: "MIT", package: "tree-sitter-rust", tag: "v0.24.2", version: "0.24.2" });
  assert.equal(createRustSourceTreeQuery, rust.createRustSourceTreeQuery);
  assert.equal(rustSyntaxFactsKey, rust.rustSyntaxFactsKey);
  await Parser.init();
  const parser = new Parser();
  const wasm = fs.readFileSync(rustParserWasmPath());
  assert.equal(createHash("sha256").update(wasm).digest("hex"), "24c89bd9252255e4aebbcbd7d2d308bd92c86dd95a130fdc80efa49577b8d738");
  parser.setLanguage(await Language.load(wasm));
  assert.equal(parser.parse("fn borrow(raw: &u8) { let _ = &raw; let _ = &raw.field; let _ = &raw const value; let _ = &raw mut value; }")?.rootNode.hasError, false);
  const rootDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "architecture-rust-package-"));
  try {
    fs.mkdirSync(path.join(rootDirectory, "src"));
    fs.writeFileSync(path.join(rootDirectory, "src/lib.rs"), "mod a;\nmod b;\nconst Q: &str = \"SELECT 1\";");
    fs.writeFileSync(path.join(rootDirectory, "src/a.rs"), "use crate::b;");
    fs.writeFileSync(path.join(rootDirectory, "src/b.rs"), "");
    const model = collectArchitectureFacts(rootDirectory, {
      layers: [], moduleKind: () => "production", rules: [() => []],
      queries: [createRustSourceTreeQuery(parser), createRustSyntaxQuery(parser)],
      sourceGlobs: ["src/**/*.rs"], sourceRoots: ["src"],
    });
    assert.deepEqual(model.moduleEdges.toArray().map(({ consumer, target }) => ({ consumer, target })), [
      { consumer: "src/a.rs", target: "src/b.rs" },
    ]);
    assert.deepEqual(model.facts.read(rustSyntaxFactsKey).map(({ text }) => text), ["SELECT 1"]);
  } finally {
    fs.rmSync(rootDirectory, { force: true, recursive: true });
  }
});

test("the unified Rust provider reads Cargo crates and cross-crate uses from captured manifests", async () => {
  await Parser.init();
  const parser = new Parser();
  parser.setLanguage(await Language.load(fs.readFileSync(rustParserWasmPath())));
  const rootDirectory = path.resolve("test/fixtures/navigation");
  const snapshot = captureDirectory(rootDirectory, "navigation", {
    capture: (filePath) => filePath.endsWith(".rs") || filePath === "Cargo.toml" || filePath.endsWith("/Cargo.toml"),
  });
  const engine = engineEsm.openEngine(snapshot, { providers: [engineEsm.rust({ parser })] });
  const crates = engine.graph.entities("package");
  assert.deepEqual(crates.map(({ name, subkind }) => [name, subkind]).sort(), [
    ["base", "crate"], ["render", "crate"], ["serde", "external"],
  ]);
  const crateNames = new Map(crates.map(({ id, name }) => [id, name]));
  const dependencies = engine.graph.relations(["crate-dependency"]);
  assert.deepEqual(dependencies.map(({ attrs, external, from, to, location }) => [
    crateNames.get(from), crateNames.get(to), attrs?.dependencyKind, attrs?.platform, attrs?.optional, attrs?.features, location.line, external,
  ]), [
    ["render", "base", "normal", undefined, true, "extras", 6, undefined],
    ["render", "base", "normal", undefined, undefined, undefined, 7, undefined],
    ["render", "base", "dev", undefined, undefined, undefined, 11, undefined],
    ["render", "base", "build", undefined, undefined, undefined, 14, undefined],
    ["render", "base", "normal", "cfg(unix)", undefined, undefined, 17, undefined],
    ["render", "serde", "normal", undefined, undefined, undefined, 8, true],
  ]);
  assert.deepEqual(engine.query().files({ crate: "render" }).dependencies({ external: true }).all().items.map(({ name }) => name), ["serde"]);
  const renderModules = engine.query().files({ crate: "render" }).all().items;
  assert.ok(renderModules.length > 0);
  assert.ok(renderModules.every(({ location }) => location.file.startsWith("crates/render/")));
  assert.deepEqual(engine.query().files({ crate: "render" }).dependencies().all().items.map(({ name }) => name), ["base"]);
  assert.deepEqual(engine.query().files("crates/render/src/audio.rs").imports().all().items.map(({ location }) => location.file), [
    "crates/base/src/lib.rs", "crates/render/src/gpu.rs",
  ]);
  const broken = engine.query().files("crates/render/tests/broken.rs").all();
  assert.equal(broken.items.length, 1);
  assert.equal(broken.limits.filter(({ kind, location }) => kind === "parse-error" && location?.file === "crates/render/tests/broken.rs").length, 0);
  const audio = engine.query().files("crates/render/src/audio.rs").all();
  assert.ok(audio.limits.some(({ kind, location }) => kind === "unresolved-use" && location?.file === "crates/render/src/audio.rs"));
});

const scopedConfig = {
  layers: [], moduleKind: () => "production", queries: [sourceTreeQuery], rules: [() => []],
  sourceGlobs: ["src/fog/**/*.ts"], sourceRoots: ["src"], tsConfigFilePath: "tsconfig.json",
  dependencyTypes: "installed",
};

test("scoped graphs keep local boundary edges without adding files or dependencies of omitted sources", () => {
  withArchitectureFixture({
    "src/fog/main.ts": "import './local'; import '../omitted'; import 'dependency';",
    "src/fog/local.ts": "export {};",
    "src/omitted.ts": "import './missing';",
    "node_modules/dependency/package.json": JSON.stringify({ types: "index.d.ts" }),
    "node_modules/dependency/index.d.ts": "export const dependency: number;",
  }, ({ rootDirectory }) => {
    const model = collectArchitectureFacts(rootDirectory, { ...scopedConfig, includeOutOfScopeEdges: true });
    assert.deepEqual(model.files.toArray().map(({ filePath }) => filePath), ["src/fog/local.ts", "src/fog/main.ts"]);
    assert.deepEqual(model.moduleEdges.toArray().map(({ target, outOfScope }) => [target, outOfScope]), [
      ["src/fog/local.ts", undefined], ["src/omitted.ts", true],
    ]);
    assert.deepEqual(model.graph.dependencies("src/fog/main.ts"), ["src/fog/local.ts", "src/omitted.ts"]);
    assert.deepEqual(model.graph.dependencies("src/omitted.ts"), []);
  });
});

test("import types use type-only edges and honor the usage's resolution mode", () => {
  withArchitectureFixture({
    "tsconfig.json": JSON.stringify({ compilerOptions: { module: "NodeNext", moduleResolution: "NodeNext" } }),
    "package.json": JSON.stringify({ imports: { "#value": { import: "./src/es.mts", require: "./src/common.cts" } } }),
    "src/main.mts": [
      "export type Value = typeof import('#value');",
      "export type Shape = import('#value', { with: { 'resolution-mode': 'require' } }).Shape;",
    ].join("\n"),
    "src/es.mts": "export const value = 1;",
    "src/common.cts": "export interface Shape {}",
  }, ({ rootDirectory }) => {
    const model = collectArchitectureFacts(rootDirectory, {
      ...scopedConfig, sourceGlobs: ["src/*.{mts,cts}"], collectCommonJs: false, includeTypeImportEdges: true,
    });
    assert.deepEqual(model.moduleEdges.typeOnly().toArray().map(({ kind, target, line }) => [kind, target, line]), [
      ["type-import", "src/es.mts", 1], ["type-import", "src/common.cts", 2],
    ]);
    assert.equal(model.moduleEdges.runtime().length, 0);
  });
});

const withDeclarationFixture = (inspect) => withArchitectureFixture({
  "src/fog/main.ts": [
    "export interface Shape<T> { value: T }",
    "export class Base {}",
    "export function setup(input: number): void {",
    "  jest.mock('./mock', () => {",
    "    class Mock extends Base implements Shape<number>, Missing { value = input; }",
    "    function helper(): Mock { return new Mock(); }",
    "    return { Mock, helper, Extra: class {} };",
    "  });",
    "  jest.mock('./other', () => { class Mock {} return Mock; });",
    "}",
  ].join("\n"),
}, ({ rootDirectory }) => inspect((overrides) => collectArchitectureFacts(rootDirectory, { ...scopedConfig, ...overrides })));

test("nested classes and functions have scope-qualified names and keep file export status", () => {
  withDeclarationFixture((collect) => {
    const model = collect({ includeNestedDeclarations: true });
    const firstMock = "setup.<callback@4:23>.Mock";
    const secondMock = "setup.<callback@9:24>.Mock";
    assert.deepEqual(model.declarations.toArray().slice(3).map(({ name, qualifiedName, exported }) => [name, qualifiedName, exported]), [
      ["Mock", firstMock, false], ["helper", "setup.<callback@4:23>.helper", false],
      ["default", "setup.<callback@4:23>.<class@7:35>", false], ["Mock", secondMock, false],
    ]);
    assert.deepEqual(model.classes.toArray().map(({ name, qualifiedName, exported }) => [name, qualifiedName, exported]), [
      ["Base", undefined, true], ["Mock", firstMock, false],
      ["default", "setup.<callback@4:23>.<class@7:35>", false], ["Mock", secondMock, false],
    ]);
  });
});

test("heritage distinguishes extends from implements and resolves local interface references", () => {
  withDeclarationFixture((collect) => {
    assert.deepEqual(collect({ includeNestedDeclarations: true, includeHeritageKinds: true }).inheritance.toArray().map(({ kind, derived, base, baseText, resolved }) =>
      [kind, derived.qualifiedName, base?.name, baseText, resolved]), [
      ["extends", "setup.<callback@4:23>.Mock", "Base", "Base", true],
      ["implements", "setup.<callback@4:23>.Mock", "Shape", "Shape<number>", true],
      ["implements", "setup.<callback@4:23>.Mock", undefined, "Missing", false],
    ]);
  });
});

test("declaration signature text is opt-in and excludes function bodies", () => {
  withDeclarationFixture((collect) => {
    assert.equal(collect().declarations.find(({ name }) => name === "setup").signature, undefined);
    const model = collect({ includeDeclarationSignatures: true, includeNestedDeclarations: true });
    assert.deepEqual(model.declarations.toArray().filter(({ kind }) => kind === "function" || kind === "interface")
      .map(({ signature }) => signature), [
      "export interface Shape<T> { value: T }", "export function setup(input: number): void", "function helper(): Mock",
    ]);
  });
});

test("source-tree defaults preserve the pre-upgrade fact bytes", () => {
  withArchitectureFixture({
    "src/fog/main.ts": [
      "import './local'; import '../omitted'; import './fog.frag';",
      "interface Shape {} class Base {}",
      "export class Main extends Base implements Shape {}",
      "export type Loaded = import('./local').Loaded;",
      "export function outer() { class Inner {}; return function helper() { return new Inner(); }; }",
      "export default class {}",
    ].join("\n"),
    "src/fog/local.ts": "export interface Loaded {}",
    "src/fog/fog.frag": "void main() {}",
    "src/omitted.ts": "export {};",
  }, ({ rootDirectory }) => {
    const model = collectArchitectureFacts(rootDirectory, scopedConfig);
    // Recording is now the default, so the empty `unresolvedImports` list is new; every other byte is unchanged.
    const normalized = JSON.stringify(model.facts.read(sourceTreeFactsKey), (key, value) =>
      key === "unresolvedImports" ? undefined
        : typeof value === "string" && value.startsWith(rootDirectory + path.sep)
        ? path.relative(rootDirectory, value).split(path.sep).join("/")
        : value);
    // SHA-256 of the serialized source-tree facts from revision 6795b1a, with fixture paths made relative.
    assert.equal(createHash("sha256").update(normalized).digest("hex"), "8fa825543184027d28bea1fcc8b2c7074b6e96277a767c9f7e57f38c693aa58e");
  });
});

test("symbol relations connect nested declarations to local and package symbols and retain unknowns", () => {
  withArchitectureFixture({
    "src/fog/main.ts": [
      "import { Item as Value, factory as make } from './target';",
      "import { load } from 'dependency';",
      "export function outer() {",
      "  function inner(): Value {",
      "    const object = new Value();",
      "    object['run']();",
      "    const callback = make;",
      "    make();",
      "    load();",
      "    absent();",
      "    return object;",
      "  }",
      "  return inner;",
      "}",
    ].join("\n"),
    "src/fog/target.ts": "export class Item { run() {} } export function factory() {}",
    "node_modules/dependency/package.json": JSON.stringify({ types: "index.d.ts" }),
    "node_modules/dependency/index.d.ts": "export declare function load(): void;",
  }, ({ rootDirectory }) => {
    const read = (options) => collectArchitectureFacts(rootDirectory, { ...scopedConfig, ...options })
      .facts.read(sourceTreeFactsKey)[0];
    const tree = read({ includeSymbolRelations: true, includeNestedDeclarations: true });
    const inner = tree.declarations.find(({ qualifiedName }) => qualifiedName === "outer.inner");
    const relations = tree.symbolRelations;
    assert.ok(Array.isArray(relations));
    const show = ({ source, kind, target, targetText, evidence, external }) => [
      evidence.filePath, evidence.line, source.qualifiedName, kind, target?.filePath,
      target?.qualifiedName ?? target?.name, targetText, external,
    ];
    assert.deepEqual(relations.filter(({ evidence }) => evidence.filePath === "src/fog/main.ts" &&
      [4, 5, 6, 7, 8, 9, 10].includes(evidence.line)).map(show), [
      ["src/fog/main.ts", 4, "outer.inner", "type-reference", "src/fog/target.ts", "Item", undefined, undefined],
      ["src/fog/main.ts", 5, "outer.inner", "construct", "src/fog/target.ts", "Item", undefined, undefined],
      ["src/fog/main.ts", 6, "outer.inner", "call", "src/fog/target.ts", "Item.run", undefined, undefined],
      ["src/fog/main.ts", 6, "outer.inner", "reference", "src/fog/main.ts", "outer.inner.object", undefined, undefined],
      ["src/fog/main.ts", 7, "outer.inner", "reference", "src/fog/target.ts", "factory", undefined, undefined],
      ["src/fog/main.ts", 8, "outer.inner", "call", "src/fog/target.ts", "factory", undefined, undefined],
      ["src/fog/main.ts", 9, "outer.inner", "call", "dependency/index.d.ts", "load", undefined, true],
      ["src/fog/main.ts", 10, "outer.inner", "call", undefined, undefined, "absent", undefined],
    ]);
    const { source } = relations.find(({ evidence }) => evidence.line === 4);
    assert.deepEqual(source, {
      filePath: inner.filePath, kind: inner.kind, name: inner.name, qualifiedName: inner.qualifiedName,
      column: inner.column, line: inner.line,
    });
    assert.equal(read({ includeNestedDeclarations: true }).symbolRelations, undefined);
  });
});

const withSymbolRelations = (files, inspect, options) =>
  withArchitectureFixture(files, ({ rootDirectory }) => {
    const tree = collectArchitectureFacts(rootDirectory, {
      ...scopedConfig, includeSymbolRelations: true, ...options,
    }).facts.read(sourceTreeFactsKey)[0];
    inspect(tree);
  });

test("relations inside locals belong to the nearest published declaration", () => {
  withSymbolRelations({ "src/fog/main.ts": [
    "function input() { return 1; }",
    "class Owner {",
    "  constructor(value = input()) {",
    "    const { local = input() } = {};",
    "    const record = { value: input() };",
    "  }",
    "  run() { const local = input(); }",
    "}",
    "function outer() { function nested() { input(); } }",
  ].join("\n") }, ({ declarations, symbolRelations }) => {
    const calls = symbolRelations.filter(({ kind }) => kind === "call");
    assert.deepEqual(calls.map(({ evidence, source, target }) =>
      [evidence.line, source.qualifiedName ?? source.name, target?.name]), [
      [3, "Owner.constructor", "input"], [4, "Owner.constructor", "input"],
      [5, "Owner.constructor", "input"], [7, "Owner.run", "input"], [9, "outer", "input"],
    ]);
    for (const { source } of symbolRelations) {
      assert.ok(declarations.some(({ filePath, name, qualifiedName, kind, line, column }) =>
        filePath === source.filePath && name === source.name && qualifiedName === source.qualifiedName &&
        kind === source.kind && line === source.line && column === source.column),
      JSON.stringify(source));
    }
  });
});

test("symbol targets use named constructor, member and function-binding scopes", () => {
  withSymbolRelations({ "src/fog/main.ts": [
    "class Owner { constructor(value: number) {} }",
    "interface Options { value: number }",
    "enum Mode { Ready }",
    "const arrow = (x: Options) => x.value + Mode.Ready;",
    "const expression = function (x: number) { return x; };",
  ].join("\n") }, ({ declarations, symbolRelations }) => {
    assert.equal(declarations.find(({ name }) => name === "constructor")?.qualifiedName, "Owner.constructor");
    const targets = symbolRelations.flatMap(({ evidence, target }) =>
      target?.qualifiedName === undefined ? [] : [[evidence.line, target.qualifiedName]]);
    assert.deepEqual(targets.filter(([line]) => line === 4 || line === 5), [
      [4, "Options.value"], [4, "arrow.x"], [4, "Mode.Ready"], [5, "expression.x"],
    ]);
  });
});

test("module initialization and unassigned arrow callbacks retain their calls", () => {
  withSymbolRelations({ "src/fog/main.ts": [
    "function input() {}",
    "input();",
    "describe('module', () => input());",
    "const run = () => { describe('named', () => input()); };",
  ].join("\n") }, ({ declarations, symbolRelations }) => {
    const module = declarations.find(({ kind }) => kind === "module");
    assert.deepEqual(module, {
      filePath: "src/fog/main.ts", kind: "module", name: "<module>",
      line: 1, column: 1, exported: false, defaultExport: false,
    });
    assert.deepEqual(symbolRelations.filter(({ kind, target }) => kind === "call" && target?.name === "input")
      .map(({ evidence, source }) => [evidence.line, source.kind, source.name]), [
      [2, "module", "<module>"], [3, "module", "<module>"], [4, "variable", "run"],
    ]);
  });
});

test("JSX opening and self-closing component tags resolve at the tag names", () => {
  withSymbolRelations({
    "src/fog/components.ts": "export function Widget() { return null; }",
    "src/fog/main.tsx": [
      "import { Widget } from './components';",
      "import * as UI from './components';",
      "const view = <Widget><UI.Widget /></Widget>;",
      "const self = <Widget />;",
    ].join("\n"),
  }, ({ symbolRelations }) => {
    assert.deepEqual(symbolRelations.filter(({ target }) => target?.name === "Widget")
      .map(({ source, kind, evidence }) => [source.name, kind, evidence.line, evidence.column]), [
      ["view", "jsx", 3, 14], ["view", "reference", 3, 15],
      ["view", "jsx", 3, 22], ["view", "reference", 3, 23], ["self", "jsx", 4, 14], ["self", "reference", 4, 15],
    ]);
  }, { sourceGlobs: ["src/fog/**/*.{ts,tsx}"] });
});

test("external targets use package-relative identities for scoped packages and compiler libraries", () => {
  withSymbolRelations({
    "src/fog/main.ts": [
      "import { load } from '@scope/dependency';",
      "function run() { return Math.min(load(), 1); }",
    ].join("\n"),
    "node_modules/@scope/dependency/package.json": JSON.stringify({ types: "types/index.d.ts" }),
    "node_modules/@scope/dependency/types/index.d.ts": "export declare function load(): number;",
  }, ({ symbolRelations }) => {
    assert.deepEqual(symbolRelations.filter(({ external, kind }) => external && kind === "call")
      .map(({ target }) => [target.filePath, target.qualifiedName ?? target.name]), [
      ["typescript/lib/lib.es5.d.ts", "Math.min"], ["@scope/dependency/types/index.d.ts", "load"],
    ]);
  });
});

test("value flow preserves tuple positions and binding scope through aliases and elisions", () => {
  withArchitectureFixture({
    "src/fog/main.tsx": [
      "import { useState } from 'stateful';",
      "function Panel() {",
      "  const state = useState();",
      "  const [a, setA] = state;",
      "  const alias = a;",
      "  { const [, a] = useState(); const ignored = { inner: a }; }",
      "  const props = { alias };",
      "  return <Panel key={alias} onClick={setA} {...props} />;",
      "}",
    ].join("\n"),
    "node_modules/stateful/package.json": JSON.stringify({ types: "index.d.ts" }),
    "node_modules/stateful/index.d.ts": "export declare function useState(): [string, () => void];",
  }, ({ rootDirectory }) => {
    const flow = createValueFlowQuery({
      id: "tuple-flow", calls: [{ members: ["0", "1"], origin: { packageName: "stateful", exportName: "useState" } }],
    });
    const model = collectArchitectureFacts(rootDirectory, {
      ...scopedConfig, sourceGlobs: ["src/fog/**/*.tsx"], queries: [sourceTreeQuery, flow],
    });
    assert.deepEqual(model.facts.read(flow.key).map(({ call, member, consumptions }) => [
      call.line, member, consumptions.map(({ name, kind, line }) => [name, kind, line]),
    ]), [
      [3, "0", [["alias", "object-property", 7], ["key", "jsx-attribute", 8], ["alias", "jsx-attribute", 8]]],
      [3, "1", [["onClick", "jsx-attribute", 8]]],
      [6, "0", []],
      [6, "1", [["inner", "object-property", 6]]],
    ]);
  });
});

test("loadTreeSitterLanguage loads bundled Python, Go, and Ruby WASM grammars in real Node without injected loaders and fails closed on missing grammars", async () => {
  const providers = [];
  for (const id of ["python", "go", "ruby"]) {
    const row = engineEsm.getTreeSitterTable(id);
    assert.ok(row, `missing table for ${id}`);
    const wasmPath = engineEsm.grammarWasmPath(id);
    assert.equal(fs.existsSync(wasmPath), true, `missing shipped wasm ${wasmPath}`);
    assert.match(wasmPath, new RegExp(`dist[/\\\\]cjs[/\\\\]tree-sitter[/\\\\]grammars[/\\\\]tree-sitter-${id}\\.wasm$`));
    const runtime = await engineEsm.loadTreeSitterLanguage(row);
    assert.equal(runtime.languageId, id);
    providers.push(engineEsm.createTreeSitterProvider(row, { runtime }));
  }

  const missingPath = path.join(os.tmpdir(), "nonexistent-tree-sitter-grammar.wasm");
  let missingError;
  await assert.rejects(
    () => engineEsm.loadTreeSitterLanguage(engineEsm.PYTHON_TREE_SITTER_TABLE, { wasmPath: missingPath }),
    (error) => {
      missingError = error;
      return error instanceof engineEsm.ProviderUnavailable;
    },
  );

  const snapshot = snapshotFromFiles({
    "src/app.py": "def py_fn():\n    return 1\n",
    "src/app.go": "package main\nfunc GoFn() {}\n",
    "src/app.rb": "def rb_fn\n  1\nend\n",
    "src/Main.java": "class Main {}\n",
  });
  const engine = engineEsm.openEngine(snapshot, {
    cache: false,
    providers: [...providers, engineEsm.unavailable("java", "Java files exist but no grammar is installed")],
  });
  assert.equal(engine.query().files("src/app.py").declarations({ name: "py_fn" }).expect(1).ok, true);
  assert.equal(engine.query().files("src/app.go").declarations({ name: "GoFn" }).expect(1).ok, true);
  assert.equal(engine.query().files("src/app.rb").declarations({ name: "rb_fn" }).expect(1).ok, true);
  const javaResult = engine.query().files("**/*.java").declarations().expect(0);
  assert.equal(javaResult.ok, false);
  assert.equal(javaResult.limits.some(({ kind, provider }) => kind === "not-collected" && provider === "java"), true);

  const unavailablePyEngine = engineEsm.openEngine(snapshot, {
    cache: false,
    providers: [engineEsm.unavailable("python", missingError.message)],
  });
  const pyMissingResult = unavailablePyEngine.query().files("**/*.py").declarations().expect(0);
  assert.equal(pyMissingResult.ok, false);
  assert.equal(pyMissingResult.limits.some(({ kind, provider }) => kind === "not-collected" && provider === "python"), true);
});

test("the engine shares one implementation across import and require, and arch-engine query exits by outcome", () => {
  assert.equal(engineEsm.openEngine, require("arch-engine/engine").openEngine);
  assert.equal(engineEsm.yaml, require("arch-engine/engine").yaml);
  assert.equal(engineEsm.getTreeSitterTable, engineCommon.getTreeSitterTable);
  assert.equal(engineEsm.loadTreeSitterLanguage, engineCommon.loadTreeSitterLanguage);
  assert.equal(engineEsm.createTreeSitterProvider, engineCommon.createTreeSitterProvider);
  assert.equal(engineEsm.grammarWasmPath, engineCommon.grammarWasmPath);
  const wgslCommon = require("arch-engine/wgsl");
  assert.equal(wgslEsm.wgsl, wgslCommon.wgsl);
  assert.equal(wgslEsm.createNagaOnlyWgslParser, wgslCommon.createNagaOnlyWgslParser);
  const yamlFixture = fs.mkdtempSync(path.join(os.tmpdir(), "yaml-query-"));
  try {
    fs.writeFileSync(path.join(yamlFixture, "ci.yml"), "build: make\n");
    const yamlResult = spawnSync(process.execPath, [path.resolve("dist/cjs/cli/main.js"), "query", "--dir", yamlFixture,
      "--one", JSON.stringify([["files", "ci.yml"], ["declarations", { qualifiedName: "build" }]])], { encoding: "utf8" });
    assert.equal(yamlResult.status, 0, yamlResult.stderr);
    assert.equal(JSON.parse(yamlResult.stdout).items[0].provider, "yaml");
  } finally {
    fs.rmSync(yamlFixture, { force: true, recursive: true });
  }
  const goFixture = fs.mkdtempSync(path.join(os.tmpdir(), "go-query-"));
  try {
    fs.writeFileSync(path.join(goFixture, "main.go"), "package main\ntype Main struct{}\n");
    const goResult = spawnSync(process.execPath, [path.resolve("dist/cjs/cli/main.js"), "query", "--dir", goFixture,
      "--one", JSON.stringify([["declarations", { name: "Main" }]])], { encoding: "utf8" });
    assert.equal(goResult.status, 0, goResult.stderr);
    assert.equal(JSON.parse(goResult.stdout).items[0].provider, "go");
  } finally {
    fs.rmSync(goFixture, { force: true, recursive: true });
  }
  const pythonFixture = fs.mkdtempSync(path.join(os.tmpdir(), "python-query-"));
  try {
    fs.writeFileSync(path.join(pythonFixture, "main.py"), "def main(): return 1\n");
    const pythonResult = spawnSync(process.execPath, [path.resolve("dist/cjs/cli/main.js"), "query", "--dir", pythonFixture,
      "--one", JSON.stringify([["files", "main.py"], ["declarations", { name: "main" }]])], { encoding: "utf8" });
    assert.equal(pythonResult.status, 0, pythonResult.stderr);
    assert.equal(JSON.parse(pythonResult.stdout).items[0].provider, "python");
  } finally {
    fs.rmSync(pythonFixture, { force: true, recursive: true });
  }
  const rubyFixture = fs.mkdtempSync(path.join(os.tmpdir(), "ruby-query-"));
  try {
    fs.writeFileSync(path.join(rubyFixture, "main.rb"), "def main\n  1\nend\n");
    const rubyResult = spawnSync(process.execPath, [path.resolve("dist/cjs/cli/main.js"), "query", "--dir", rubyFixture,
      "--one", JSON.stringify([["files", "main.rb"], ["declarations", { name: "main" }]])], { encoding: "utf8" });
    assert.equal(rubyResult.status, 0, rubyResult.stderr);
    assert.equal(JSON.parse(rubyResult.stdout).items[0].provider, "ruby");
  } finally {
    fs.rmSync(rubyFixture, { force: true, recursive: true });
  }
  const javaFixture = fs.mkdtempSync(path.join(os.tmpdir(), "java-query-"));
  try {
    fs.writeFileSync(path.join(javaFixture, "Main.java"), "class Main {}\n");
    const javaResult = spawnSync(process.execPath, [path.resolve("dist/cjs/cli/main.js"), "query", "--dir", javaFixture,
      "--expect", "0", JSON.stringify([["files", "Main.java"], ["declarations"]])], { encoding: "utf8" });
    assert.equal(javaResult.status, 1, javaResult.stderr);
    assert.equal(JSON.parse(javaResult.stdout).limits.some(({ kind, provider }) => kind === "not-collected" && provider === "java"), true);
  } finally {
    fs.rmSync(javaFixture, { force: true, recursive: true });
  }
  const wgslFixture = fs.mkdtempSync(path.join(os.tmpdir(), "wgsl-query-"));
  try {
    fs.writeFileSync(path.join(wgslFixture, "main.wgsl"), "fn helper() {}\n");
    const wgslResult = spawnSync(process.execPath, [path.resolve("dist/cjs/cli/main.js"), "query", "--dir", wgslFixture,
      "--one", JSON.stringify([["files", "main.wgsl"], ["declarations", { name: "helper" }]])], { encoding: "utf8" });
    assert.equal(wgslResult.status, 0, wgslResult.stderr);
    const result = JSON.parse(wgslResult.stdout).items[0];
    assert.equal(result.provider, "wgsl");
    assert.deepEqual({ canonicalKind: result.attrs.canonicalKind, canonicalVersion: result.attrs.canonicalVersion,
      canonicalCertainty: result.attrs.canonicalCertainty }, {
      canonicalKind: "naga-ir", canonicalVersion: "30.0.2", canonicalCertainty: "structural (IR)",
    });
  } finally {
    fs.rmSync(wgslFixture, { force: true, recursive: true });
  }
  const fixture = path.resolve("test/fixtures/navigation");
  const query = (...args) => spawnSync(process.execPath, [path.resolve("dist/cjs/cli/main.js"), "query", "--dir", fixture, ...args], { encoding: "utf8" });
  const encode = { kind: "function", name: "encodeSpectrum" };

  const one = query("--one", JSON.stringify([["files", "src/audio/**"], ["declarations", encode]]));
  assert.equal(one.status, 0, one.stderr);
  const [entity] = JSON.parse(one.stdout).items;
  assert.deepEqual([entity.location.file, entity.location.line, entity.location.endLine], ["src/audio/encode.ts", 5, 14]);

  const scopedDeclarations = [["files", "src/**/*.ts"], ["declarations", encode]];
  const several = query("--one", JSON.stringify(scopedDeclarations));
  assert.equal(several.status, 1);
  assert.equal(JSON.parse(several.stdout).error.code, "several");

  const cut = JSON.parse(query("--limit", "1", JSON.stringify(scopedDeclarations)).stdout);
  assert.deepEqual([cut.items.length, cut.truncated], [1, 1]);

  const expectation = query("--expect", "2", JSON.stringify(scopedDeclarations));
  assert.deepEqual([expectation.status, JSON.parse(expectation.stdout).ok], [0, true]);

  assert.equal(query(JSON.stringify([["targets"]])).status, 2);
  assert.equal(query("--bogus", "[]").status, 2);

  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "query-cache-"));
  try {
    const cached1 = query("--cache-dir", cacheDir, "--one", JSON.stringify([["files", "src/audio/**"], ["declarations", encode]]));
    const cached2 = query("--cache-dir", cacheDir, "--one", JSON.stringify([["files", "src/audio/**"], ["declarations", encode]]));
    assert.equal(cached1.status, 0, cached1.stderr);
    assert.equal(cached2.status, 0, cached2.stderr);
    assert.equal(cached1.stdout, cached2.stdout);
    assert.ok(fs.readdirSync(cacheDir).some((name) => name.endsWith(".v8.gz")));
    assert.equal(query("--cache-dir", path.join(fixture, ".cache"), "--one", JSON.stringify([["files", "src/audio/**"]])).status, 2);
  } finally {
    fs.rmSync(cacheDir, { force: true, recursive: true });
  }
});

test("arch-engine rules diagnose honors optional scope and report-only target failures", () => {
  const fixture = path.resolve("test/fixtures/navigation");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "outside-scope-"));
  try {
    const config = path.join(directory, "gate.cjs");
    const diagnose = (failOn) => {
      fs.writeFileSync(config, `module.exports = {
        rules: [{
          id: "audio-boundary",
          scope: (q) => q.files("src/audio/**"),
          check: () => [{
            ruleId: "audio-boundary",
            source: { filePath: "src/video/encode.ts" },
            what: "outside audio",
            why: "Keep audio findings within audio.",
            how: "Report the finding on the audio source.",
          }],
        }, {
          id: "report-target", scope: (q) => q.files("src/audio/**"),
          target: (q) => q.files("src/absent/**"), check: () => [],
        }],
        gating: ["audio-boundary"],
        baseline: { file: "baseline.json", entries: [{ rule: "audio-boundary", path: "src/video/encode.ts", what: "outside audio" }] },
        failOn: ${JSON.stringify(failOn)},
      };`);
      return spawnSync(process.execPath, [
        path.resolve("dist/cjs/cli/main.js"), "rules", "diagnose", "--dir", fixture, "--rules", config, "--json",
      ], { encoding: "utf8" });
    };

    const passing = diagnose({});
    assert.equal(passing.status, 0, passing.stderr);
    const rows = JSON.parse(passing.stdout).rules;
    assert.equal(rows.find(({ id }) => id === "report-target").flag, "empty-target");
    const row = rows.find(({ id }) => id === "audio-boundary");
    assert.equal(row.flag, "outside-scope");
    assert.equal(row.findings.accepted, 1);

    const empty = diagnose({ emptyTarget: true });
    assert.equal(empty.status, 1, empty.stderr);
    assert.deepEqual(JSON.parse(empty.stdout).failures, ["report-target: declared target matches nothing"]);

    const failing = diagnose({ outsideScope: true });
    assert.equal(failing.status, 1, failing.stderr);
    assert.deepEqual(JSON.parse(failing.stdout).failures, ["audio-boundary: 1 outside-scope finding(s)"]);
  } finally {
    fs.rmSync(directory, { force: true, recursive: true });
  }
});

test("arch-engine rules diagnose runs a project's gate module and exits by its outcome", () => {
  assert.equal(gateEsm.runGate, require("arch-engine/gate").runGate);
  const fixture = path.resolve("test/fixtures/navigation");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "gate-"));
  try {
    const write = (name, rules) => {
      const file = path.join(directory, name);
      fs.writeFileSync(file, `module.exports = { gating: ["lively", "vacuous"], rules: [${rules}] };`);
      return file;
    };
    const lively = "{ id: \"lively\", scope: (q) => q.files(\"src/audio/**\"), check: () => [] }";
    const vacuous = "{ id: \"vacuous\", scope: (q) => q.files(\"src/none/**\"), minPopulation: 1, check: () => [] }";
    const diagnose = (file, ...args) => spawnSync(process.execPath, [path.resolve("dist/cjs/cli/main.js"), "rules", "diagnose", "--dir", fixture, "--rules", file, ...args], { encoding: "utf8" });

    const passing = diagnose(write("pass.cjs", lively), "--json");
    assert.equal(passing.status, 0, passing.stderr);
    assert.deepEqual(JSON.parse(passing.stdout).rules.map(({ id, flag }) => [id, flag]), [["lively", "ok"]]);

    const failing = diagnose(write("fail.cjs", `${lively}, ${vacuous}`));
    assert.equal(failing.status, 1);
    assert.match(failing.stdout, /vacuous: 0 subject\(s\), below the declared minimum 1/u);

    assert.equal(diagnose(path.join(directory, "missing.cjs")).status, 2);
    assert.equal(spawnSync(process.execPath, [path.resolve("dist/cjs/cli/main.js"), "rules", "diagnose"], { encoding: "utf8" }).status, 2);
  } finally {
    fs.rmSync(directory, { force: true, recursive: true });
  }
});

test("query CLI runs under Node --permission with external fixture reads blocked", () => {
  const rev1 = path.resolve("test/fixtures/sandbox-pipeline");
  const cli = path.resolve("dist/cjs/cli/main.js");
  const cliCheck = spawnSync(
    process.execPath,
    [cli, "query", "--dir", rev1, "--one", JSON.stringify([["files", "src/pipeline/**"], ["declarations", { kind: "function", name: "processFrame" }], ["sites", { kind: "call", target: { name: "dispatchBatch" } }]])],
    { encoding: "utf8" },
  );
  assert.equal(cliCheck.status, 0, cliCheck.stderr);

  const distDir = path.resolve("dist");
  const nodeModulesDir = path.resolve("node_modules");
  const packageJson = path.resolve("package.json");
  const files = {
    "tsconfig.json": fs.readFileSync(path.join(rev1, "tsconfig.json"), "utf8"),
    "src/bus/dispatch.ts": fs.readFileSync(path.join(rev1, "src/bus/dispatch.ts"), "utf8"),
    "src/bus/index.ts": fs.readFileSync(path.join(rev1, "src/bus/index.ts"), "utf8"),
    "src/bus/types.ts": fs.readFileSync(path.join(rev1, "src/bus/types.ts"), "utf8"),
    "src/pipeline/frame.ts": fs.readFileSync(path.join(rev1, "src/pipeline/frame.ts"), "utf8"),
  };
  const pinnedPackage = (owner, specifier, name) => {
    const file = createRequire(owner).resolve(specifier + "/package.json");
    const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(manifest.name, name);
    assert.equal(manifest.version, "7.1.2");
    return file;
  };
  const client = pinnedPackage(require.resolve("arch-engine/engine"), "typescript7", "typescript");
  const name = "@typescript/typescript-" + process.platform + "-" + process.arch;
  const native = pinnedPackage(client, name, name);
  const executable = path.join(path.dirname(native), "lib", process.platform === "win32" ? "tsc.exe" : "tsc");
  assert.ok(fs.statSync(executable).isFile());
  assert.ok(fs.realpathSync(executable).startsWith(fs.realpathSync(nodeModulesDir) + path.sep));

  // Run in a fresh process per permission set. Install the guard before loading the engine.
  function sandbox(allowCompiler) {
    const assert = require("node:assert/strict");
    const fs = require("node:fs");
    const cp = require("node:child_process");
    const forward = cp.spawn;
    const spawnChild = cp.ChildProcess.prototype.spawn;
    let attempts = 0;
    let child;
    let denied;
    function unexpected() {
      attempts++;
      assert.fail("Unexpected child process API");
    }
    for (const key of ["exec", "execFile", "execFileSync", "execSync", "fork", "spawnSync"]) cp[key] = unexpected;
    cp.ChildProcess.prototype.spawn = unexpected;
    cp.spawn = (...invocation) => {
      assert.equal(++attempts, 1, "Unexpected second compiler launch");
      const args = [
        "--api", "--cwd", process.env.U4B_ROOT, "--useCaseSensitiveFileNames=true",
        "--callbacks=realpath:identity,stat:fakeStat,writeFile:error,removeFile:error,readFile,fileExists,directoryExists,getAccessibleEntries",
      ];
      let options = { stdio: ["pipe", "pipe", "inherit"] };
      if (process.platform === "win32") {
        const pipe = invocation[1]?.[6];
        const prefix = "\\\\.\\pipe\\typescript-sync-" + process.pid + "-";
        assert.ok(typeof pipe === "string" && pipe.startsWith(prefix));
        assert.match(pipe.slice(prefix.length), /^[0-9a-f]{32}$/u);
        args.push("--pipe", pipe);
        options = { stdio: ["ignore", "ignore", "inherit"], windowsHide: true };
      }
      const expected = [process.env.U4B_COMPILER, args, options];
      assert.deepEqual(invocation, expected, "Unexpected compiler invocation");
      try {
        cp.ChildProcess.prototype.spawn = spawnChild;
        child = forward(...expected);
        return child;
      } catch (error) {
        denied = error;
        throw error;
      } finally {
        cp.ChildProcess.prototype.spawn = unexpected;
      }
    };
    require("node:module").syncBuiltinESMExports();
    const { openEngine, QueryError, typescript } = require(process.env.U4B_ENGINE);
    const { snapshotFromFiles } = require(process.env.U4B_SNAPSHOT);
    const snap = snapshotFromFiles(JSON.parse(process.env.U4B_FILES));
    const eng = openEngine(snap, { cache: false, providers: [typescript({ tsconfig: "tsconfig.json" })] });
    const query = eng.fromJSON([
      ["files", "src/pipeline/**"], ["declarations", { kind: "function", name: "processFrame" }],
      ["sites", { kind: "call", target: { name: "dispatchBatch" } }],
    ]);
    let blocked = false;
    try {
      fs.readFileSync(process.env.U4B_BLOCKED_FILE, "utf8");
    } catch (error) {
      blocked = error.code === "ERR_ACCESS_DENIED";
    }
    assert.equal(blocked, true);
    if (!allowCompiler) {
      assert.equal(denied?.code, "ERR_ACCESS_DENIED");
      assert.equal(child, undefined);
      assert.deepEqual(query.all().items, []);
      assert.throws(() => query.one(), (error) => {
        assert.ok(error instanceof QueryError);
        assert.equal(error.code, "not-collected");
        assert.deepEqual(error.places, []);
        assert.ok(error.message.includes(denied.message));
        assert.ok(error.limits.some(({ kind, provider, detail }) =>
          kind === "parse-error" && provider === "typescript" && detail === denied.message));
        return true;
      });
      assert.equal(attempts, 1);
      return;
    }
    const hit = query.one();
    assert.equal(attempts, 1);
    assert.ok(child);
    process.stdout.write(JSON.stringify({ file: hit.location.file, blocked }));
  }
  const run = (allowCompiler) => spawnSync(
    process.execPath,
    [
      "--permission",
      ...(allowCompiler ? ["--allow-child-process"] : []),
      `--allow-fs-read=${distDir}`,
      `--allow-fs-read=${nodeModulesDir}`,
      `--allow-fs-read=${packageJson}`,
      "-e",
      "(" + sandbox.toString() + ")(" + allowCompiler + ");",
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        U4B_BLOCKED_FILE: path.join(rev1, "src/pipeline/frame.ts"),
        U4B_COMPILER: executable,
        U4B_ENGINE: path.resolve("dist/cjs/engine/index.js"),
        U4B_FILES: JSON.stringify(files),
        U4B_ROOT: require("arch-engine/snapshot").VIRTUAL_ROOT,
        U4B_SNAPSHOT: path.resolve("dist/cjs/snapshot/snapshot.js"),
      },
    },
  );
  const denied = run(false);
  assert.equal(denied.status, 0, denied.stderr);
  assert.equal(denied.stdout, "");
  const sandboxed = run(true);
  assert.equal(sandboxed.status, 0, sandboxed.stderr);
  assert.deepEqual(JSON.parse(sandboxed.stdout), { blocked: true, file: "src/pipeline/frame.ts" });
});

test("package manifest and shipped skills include skills/arch-engine-query/SKILL.md under arch-engine", () => {
  const manifest = JSON.parse(fs.readFileSync(path.resolve("package.json"), "utf8"));
  assert.equal(manifest.name, "arch-engine");
  assert.ok(Array.isArray(manifest.files) && manifest.files.includes("skills"));
  const skillPath = path.resolve("skills/arch-engine-query/SKILL.md");
  assert.equal(fs.statSync(skillPath).isFile(), true);
  const skillText = fs.readFileSync(skillPath, "utf8");
  assert.match(skillText, /^name:\s*arch-engine-query$/m);
  assert.match(skillText, /"arch-engine\/engine"/);
  assert.match(skillText, /"arch-engine\/querying"/);
});

test("arch-engine query skips TypeScript initialization for Rust-only queries while keeping missing-TS fail-closed", () => {
  const mixedDir = fs.mkdtempSync(path.join(os.tmpdir(), "mixed-cli-"));
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "mixed-cache-"));
  try {
    fs.mkdirSync(path.join(mixedDir, "src"));
    fs.writeFileSync(path.join(mixedDir, "Cargo.toml"), "[package]\nname = \"crate_one\"\nversion = \"0.1.0\"\n");
    fs.writeFileSync(path.join(mixedDir, "src/lib.rs"), "pub fn rust_fn() {}\n");
    fs.writeFileSync(path.join(mixedDir, "tsconfig.json"), JSON.stringify({ compilerOptions: { target: "ES2022" }, include: ["src/**/*.ts"] }));
    fs.writeFileSync(path.join(mixedDir, "src/app.ts"), "export const app = 1;\n");

    const cli = path.resolve("dist/cjs/cli/main.js");
    const run = (cacheSub, steps) => {
      const subDir = path.join(cacheDir, cacheSub);
      const res = spawnSync(process.execPath, [cli, "query", "--dir", mixedDir, "--cache-dir", subDir, JSON.stringify(steps)], { encoding: "utf8" });
      const gzFiles = fs.readdirSync(subDir).filter((name) => name.endsWith(".v8.gz"));
      const payload = v8.deserialize(zlib.gunzipSync(fs.readFileSync(path.join(subDir, gzFiles[0]))));
      return { payload, res };
    };

    const cratesRun = run("crates", [["packages", { kind: "crate" }]]);
    assert.equal(cratesRun.res.status, 0, cratesRun.res.stderr);
    assert.equal(JSON.parse(cratesRun.res.stdout).items[0].name, "crate_one");
    assert.deepEqual(cratesRun.payload.outputs.map(({ provider }) => provider), ["rust"]);

    const rsFilesRun = run("rs-files", [["files", "**/*.rs"], ["declarations"]]);
    assert.equal(rsFilesRun.res.status, 0, rsFilesRun.res.stderr);
    assert.deepEqual(rsFilesRun.payload.outputs.map(({ provider }) => provider), ["rust"]);

    fs.unlinkSync(path.join(mixedDir, "tsconfig.json"));
    const missingTs = spawnSync(process.execPath, [cli, "query", "--dir", mixedDir, "--one", JSON.stringify([["files", "src/app.ts"], ["declarations"]])], { encoding: "utf8" });
    assert.equal(missingTs.status, 1);
    assert.equal(JSON.parse(missingTs.stdout).error.code, "not-collected");
  } finally {
    fs.rmSync(mixedDir, { force: true, recursive: true });
    fs.rmSync(cacheDir, { force: true, recursive: true });
  }
});

test("arch-engine query handles Cargo.toml without .rs files and mixed multi-globs into uncaptured directories", () => {
  const cli = path.resolve("dist/cjs/cli/main.js");
  const cargoTsOnly = fs.mkdtempSync(path.join(os.tmpdir(), "cargo-ts-only-"));
  const uncapturedDirRepo = fs.mkdtempSync(path.join(os.tmpdir(), "mixed-uncaptured-"));
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "mixed-uncaptured-cache-"));
  try {
    fs.mkdirSync(path.join(cargoTsOnly, "src"));
    fs.writeFileSync(path.join(cargoTsOnly, "Cargo.toml"), "[package]\nname = \"crate_one\"\nversion = \"0.1.0\"\n");
    fs.writeFileSync(path.join(cargoTsOnly, "tsconfig.json"), JSON.stringify({ compilerOptions: { target: "ES2022" }, include: ["src/**/*.ts"] }));
    fs.writeFileSync(path.join(cargoTsOnly, "src/app.ts"), "export const app = 1;\n");

    const cratesWithoutRs = spawnSync(
      process.execPath,
      [cli, "query", "--dir", cargoTsOnly, JSON.stringify([["packages", { kind: "crate" }]])],
      { encoding: "utf8" },
    );
    assert.equal(cratesWithoutRs.status, 0, cratesWithoutRs.stderr);
    const parsedCrates = JSON.parse(cratesWithoutRs.stdout);
    assert.deepEqual(parsedCrates.items, []);
    assert.ok(parsedCrates.limits.some(({ kind, provider }) => kind === "not-collected" && provider === "typescript"));

    fs.mkdirSync(path.join(uncapturedDirRepo, "src"));
    fs.mkdirSync(path.join(uncapturedDirRepo, "web/.git"), { recursive: true });
    fs.writeFileSync(path.join(uncapturedDirRepo, "Cargo.toml"), "[package]\nname = \"crate_one\"\nversion = \"0.1.0\"\n");
    fs.writeFileSync(path.join(uncapturedDirRepo, "src/lib.rs"), "pub fn rust_fn() {}\n");
    fs.writeFileSync(path.join(uncapturedDirRepo, "tsconfig.json"), JSON.stringify({ compilerOptions: { target: "ES2022" }, include: ["src/**/*.ts"] }));
    fs.writeFileSync(path.join(uncapturedDirRepo, "src/app.ts"), "export const app = 1;\n");

    const runMulti = (cacheSub, globs) => {
      const subDir = path.join(cacheDir, cacheSub);
      const res = spawnSync(process.execPath, [cli, "query", "--dir", uncapturedDirRepo, "--cache-dir", subDir, JSON.stringify([["files", globs]])], { encoding: "utf8" });
      const gzFiles = fs.readdirSync(subDir).filter((name) => name.endsWith(".v8.gz"));
      const payload = v8.deserialize(zlib.gunzipSync(fs.readFileSync(path.join(subDir, gzFiles[0]))));
      return { payload, res };
    };

    for (const [label, globs] of [
      ["brace-sub", ["src/lib.rs", "web/sub/*.{tsx,jsx}"]],
      ["deep-sub", ["src/lib.rs", "web/sub/**"]],
    ]) {
      const { payload, res } = runMulti(label, globs);
      assert.equal(res.status, 0, res.stderr);
      assert.deepEqual(payload.outputs.map(({ provider }) => provider).sort(), ["rust", "typescript"]);
    }
  } finally {
    fs.rmSync(cargoTsOnly, { force: true, recursive: true });
    fs.rmSync(uncapturedDirRepo, { force: true, recursive: true });
    fs.rmSync(cacheDir, { force: true, recursive: true });
  }
});
