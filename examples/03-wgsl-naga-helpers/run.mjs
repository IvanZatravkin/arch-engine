import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { openEngine, wgsl } from "arch-engine/engine";
import { captureDirectory, snapshotFromFiles } from "arch-engine/snapshot";
import { createNagaOnlyWgslParser } from "arch-engine/wgsl";

const require = createRequire(import.meta.url);
const directory = path.dirname(fileURLToPath(import.meta.url));
const wasmPath = path.join(path.dirname(require.resolve("arch-engine/wgsl")), "naga_bridge.wasm");
const nagaParser = createNagaOnlyWgslParser(fs.readFileSync(wasmPath), "example-naga-30.0.2");

const snapshot = captureDirectory(path.join(directory, "fixtures"), "wgsl-helpers", {
  capture: (filePath) => filePath.endsWith(".wgsl"),
});
const engine = openEngine(snapshot, { cache: false, providers: [wgsl({ parser: nagaParser })] });

const irDeclarations = engine
  .query()
  .files("shaders/**/*.wgsl")
  .declarations()
  .where({ attrs: { helperEquivalenceVersion: "naga-30.0.2-v1" } });
const allIr = irDeclarations.all();
assert.deepEqual(allIr.limits, []);

const byCanonicalForm = new Map();
for (const decl of allIr.items) {
  if (decl.attrs?.isTrivial || decl.attrs?.stage !== undefined) continue;
  const form = decl.attrs?.helperEquivalenceForm;
  assert.equal(typeof form, "string");
  byCanonicalForm.set(form, [...(byCanonicalForm.get(form) ?? []), decl.name]);
}
const duplicateHelpers = [...byCanonicalForm.values()]
  .filter((names) => names.length > 1)
  .map((names) => [...names].sort());

const trivialHelpers = engine
  .query()
  .files("shaders/**/*.wgsl")
  .declarations()
  .where({ attrs: { isTrivial: true } })
  .all()
  .items.map(({ name }) => name);

const syntaxOnlyParser = {
  key: "example-syntax-only-no-ir",
  parse: () => ({
    syntax: {
      functions: [{ name: "only", stages: [], span: [0, 37], calls: [], bindings: [] }],
      aliases: [],
      types: [],
    },
  }),
};
const missingIrEngine = openEngine(
  snapshotFromFiles({ "shaders/only.wgsl": "fn only(v: f32) -> f32 { return v; }\n" }),
  { cache: false, providers: [wgsl({ parser: syntaxOnlyParser })] },
);
const missingTrivial = missingIrEngine
  .query()
  .files("shaders/only.wgsl")
  .declarations()
  .where({ attrs: { isTrivial: true } })
  .expect(0);
const missingCanonical = missingIrEngine
  .query()
  .files("shaders/only.wgsl")
  .declarations()
  .where({ attrs: { canonicalKind: "naga-ir", canonicalVersion: "30.0.2" } })
  .expect(0);

const output = {
  nagaIr: {
    functionsChecked: allIr.items.map(({ name, attrs }) => ({
      name,
      isTrivial: attrs?.isTrivial,
      canonicalKind: attrs?.canonicalKind,
      canonicalVersion: attrs?.canonicalVersion,
      helperEquivalenceVersion: attrs?.helperEquivalenceVersion,
    })),
    trivialHelpers,
    duplicateHelpers,
  },
  missingIrFailsClosed: {
    trivialExpectZero: {
      ok: missingTrivial.ok,
      count: missingTrivial.count,
      limits: missingTrivial.limits.map(({ kind, provider, detail }) => ({ kind, provider, detail })),
    },
    canonicalExpectZero: {
      ok: missingCanonical.ok,
      count: missingCanonical.count,
      limits: missingCanonical.limits.map(({ kind, provider, detail }) => ({ kind, provider, detail })),
    },
  },
};

process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
