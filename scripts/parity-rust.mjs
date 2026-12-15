import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { parseArgs } from "node:util";

const USAGE = [
  "Usage: node scripts/parity-rust.mjs --arch-lens-dir <dir> --rust-target-dir <dir> [--revision <rev>]",
  "  Positional: <arch-lens-dir> <rust-target-dir> [revision]",
  "  Env: ARCHLENS_DIR (or ARCH_LENS_DIR), RUST_TARGET_DIR, RUST_TARGET_REV (default: HEAD)",
].join("\n");

let parsedArgs;
try {
  parsedArgs = parseArgs({
    allowPositionals: true,
    options: {
      "arch-lens-dir": { type: "string" },
      "rust-target-dir": { type: "string" },
      "target-dir": { type: "string" },
      revision: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
} catch (error) {
  console.error(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
  process.exit(2);
}

if (parsedArgs.values.help) {
  console.log(USAGE);
  process.exit(0);
}

if (parsedArgs.positionals.length > 3) {
  console.error(`Too many positional arguments.\n${USAGE}`);
  process.exit(2);
}

const rawArchLensDir = parsedArgs.values["arch-lens-dir"]
  ?? parsedArgs.positionals[0]
  ?? process.env.ARCHLENS_DIR
  ?? process.env.ARCH_LENS_DIR;
const rawRustTargetDir = parsedArgs.values["rust-target-dir"]
  ?? parsedArgs.values["target-dir"]
  ?? parsedArgs.positionals[1]
  ?? process.env.RUST_TARGET_DIR;
const rawRevision = parsedArgs.values.revision
  ?? parsedArgs.positionals[2]
  ?? process.env.RUST_TARGET_REV
  ?? "HEAD";

if (!rawArchLensDir?.trim() || !rawRustTargetDir?.trim() || !rawRevision?.trim()) {
  console.error(`Both ArchLens directory and Rust target repository directory are required.\n${USAGE}`);
  process.exit(2);
}

const archLensDir = path.resolve(rawArchLensDir);
const rustTargetDir = path.resolve(rawRustTargetDir);
const revision = rawRevision.trim();

const archLensCargoPath = path.join(archLensDir, "dist", "rust", "cargo.js");
if (!fs.existsSync(archLensCargoPath)) {
  console.error(`Built ArchLens cargo module not found at ${archLensCargoPath}. Pass --arch-lens-dir or set ARCHLENS_DIR.`);
  process.exit(2);
}
if (!fs.existsSync(rustTargetDir)) {
  console.error(`Rust target repository directory not found at ${rustTargetDir}. Pass --rust-target-dir or set RUST_TARGET_DIR.`);
  process.exit(2);
}

const require = createRequire(path.join(process.cwd(), "package.json"));
const { captureGit, defaultCapture } = require("./dist/cjs/snapshot/index.js");
const { openEngine, rust } = require("./dist/cjs/engine/index.js");
const { rustParserWasmPath } = require("./dist/cjs/rust/index.js");
const { hasCargoParser } = require("./dist/cjs/rust/cargo.js");
const { Parser, Language } = await import("web-tree-sitter");

const archLensRequire = createRequire(path.join(archLensDir, "package.json"));
const { buildRustSide } = archLensRequire(archLensCargoPath);

const snapshot = captureGit(rustTargetDir, revision, {
  capture: (file) => defaultCapture(file) || file.endsWith(".rs") || file === "Cargo.toml" || file.endsWith("/Cargo.toml"),
});
const missed = snapshot.uncaptured.filter(({ path: file }) => file === "Cargo.toml" || file.endsWith("/Cargo.toml") || file.endsWith(".rs"));
assert.deepEqual(missed, []);
assert.equal(hasCargoParser(), true);

await Parser.init();
const parser = new Parser();
parser.setLanguage(await Language.load(fs.readFileSync(rustParserWasmPath())));
const engine = openEngine(snapshot, { providers: [rust({ parser })] });
const archLens = await buildRustSide({
  revision: snapshot.revision,
  files: { ...snapshot.files },
  inventory: [...Object.keys(snapshot.files), ...snapshot.uncaptured.map(({ path: file }) => file)],
});
assert.ok(archLens);

const sorted = (values) => values.slice().sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
const diffSets = (engineItems, archLensItems) => {
  const engineKeys = new Set(engineItems.map((item) => JSON.stringify(item)));
  const archLensKeys = new Set(archLensItems.map((item) => JSON.stringify(item)));
  return {
    missingInEngine: archLensItems.filter((item) => !engineKeys.has(JSON.stringify(item))),
    extraInEngine: engineItems.filter((item) => !archLensKeys.has(JSON.stringify(item))),
  };
};

const engineCrates = sorted(engine.graph.entities("package").map(({ attrs, location, name }) => [
  name, location.file, location.line, attrs?.externalDependencies ?? 0,
]));
const archLensCrates = sorted(archLens.crates.map(({ external, id, line, manifest }) => [id, manifest, line, external]));
const crateDiff = diffSets(engineCrates, archLensCrates);

const crateName = new Map(engine.graph.entities("package").map(({ id, name }) => [id, name]));
const engineEdges = sorted(engine.graph.relations(["crate-dependency"]).map(({ attrs, from, to, location }) => [
  crateName.get(from), crateName.get(to), attrs?.dependencyKind, attrs?.platform,
  attrs?.optional === true ? (attrs.features ?? "").split(",").filter(Boolean).sort() : undefined,
  location.file, location.line,
]));
const archLensEdges = sorted(archLens.edges.map(({ anchor, dependencyKind, from, optional, platform, to }) => [
  from, to, dependencyKind, platform, optional?.features.slice().sort(), anchor.file, anchor.line,
]));
const edgeDiff = diffSets(engineEdges, archLensEdges);
const dependencyQuery = engine.query().files("**/*.rs").dependencies();
const dependencyQueryEntities = dependencyQuery.all().items.length;
const dependencyQueryRelations = dependencyQuery.inspect().touched.relations.length;

const engineModules = engine.graph.entities("module").filter(({ provider }) => provider === "rust");
const engineModuleFiles = engineModules.map(({ location }) => location.file).sort();
const archLensModuleFiles = [...new Set(archLens.modules.filter(({ kind }) => kind !== "inline").map(({ file }) => file))].sort();
const moduleDiff = diffSets(engineModuleFiles, archLensModuleFiles);

const moduleFile = new Map(archLens.modules.map(({ file, id }) => [id, file]));
const engineModuleById = new Map(engineModules.map(({ id, location }) => [id, location.file]));
const comparable = (from, to, line, isPublic) => [from, to, line, isPublic];
const engineUses = engine.graph.relations(["imports", "re-exports"]).filter(({ provider }) => provider === "rust").map(({ attrs, from, kind, location, to }) =>
  comparable(engineModuleById.get(from), engineModuleById.get(to), location.line, kind === "re-exports" || attrs?.importKind === "re-export"));
const archLensUses = archLens.uses.map(({ anchor, from, pub, to }) => [
  moduleFile.get(from), moduleFile.get(to), anchor.line, pub === true,
]).filter(([from, to]) => from !== undefined && to !== undefined && from !== to);
const normalizedEngineUses = sorted([...new Map(engineUses.map((edge) => [JSON.stringify(edge), edge])).values()]);
const normalizedArchLensUses = sorted([...new Map(archLensUses.map((edge) => [JSON.stringify(edge), edge])).values()]);
const useDiff = diffSets(normalizedEngineUses, normalizedArchLensUses);

const mismatches = [];
if (crateDiff.missingInEngine.length > 0 || crateDiff.extraInEngine.length > 0) mismatches.push("crates");
if (edgeDiff.missingInEngine.length > 0 || edgeDiff.extraInEngine.length > 0 || dependencyQueryRelations !== engineEdges.length) {
  mismatches.push("crate-dependency");
}
if (moduleDiff.missingInEngine.length > 0 || moduleDiff.extraInEngine.length > 0) mismatches.push("modules");
if (useDiff.missingInEngine.length > 0 || useDiff.extraInEngine.length > 0) mismatches.push("uses");

console.log(JSON.stringify({
  targetRevision: snapshot.revision,
  rustTargetDir,
  archLensDir,
  crates: {
    engine: engineCrates.length,
    archLens: archLensCrates.length,
    archLensOtherWorkspaces: archLens.otherWorkspaces ?? [],
    missingInEngine: crateDiff.missingInEngine,
    extraInEngine: crateDiff.extraInEngine,
  },
  crateDependencies: {
    engine: engineEdges.length,
    archLens: archLensEdges.length,
    dependencyQueryEntities,
    dependencyQueryRelations,
    missingInEngine: edgeDiff.missingInEngine,
    extraInEngine: edgeDiff.extraInEngine,
  },
  modules: {
    engineModuleFiles: engineModuleFiles.length,
    archLensDistinctFileModules: archLensModuleFiles.length,
    missingInEngine: moduleDiff.missingInEngine,
    extraInEngine: moduleDiff.extraInEngine,
  },
  uses: {
    engineUseEdges: normalizedEngineUses.length,
    archLensComparableUseEdges: normalizedArchLensUses.length,
    missingInEngineCount: useDiff.missingInEngine.length,
    extraInEngineCount: useDiff.extraInEngine.length,
    missingInEngineSample: useDiff.missingInEngine.slice(0, 10),
    extraInEngineSample: useDiff.extraInEngine.slice(0, 10),
  },
  mismatches,
}, null, 2));

if (mismatches.length > 0) process.exit(1);
