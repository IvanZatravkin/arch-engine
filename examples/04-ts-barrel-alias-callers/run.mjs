import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { openEngine, typescript } from "arch-engine/engine";
import { captureDirectory } from "arch-engine/snapshot";

const directory = path.dirname(fileURLToPath(import.meta.url));
const snapshot = captureDirectory(path.join(directory, "fixtures"), "ts-barrel-alias");
const engine = openEngine(snapshot, {
  cache: false,
  providers: [typescript({ tsconfig: "tsconfig.json" })],
});

const calls = engine
  .query()
  .files("src/**")
  .sites({ kind: "call", target: { name: "saveDraft", file: "src/core/legacy-store.ts" } });

const allowed = [
  "src/app/direct.ts:4",
  "src/app/via-barrel.ts:6",
];

const verdict = calls.expect(allowed.length);
assert.ok(verdict.ok, verdict.message);

const actual = calls.all().items.map(({ location }) => `${location.file}:${location.line}`);
assert.deepEqual(actual, allowed);

const enclosingCallers = calls.container().all().items.map(({ location, name }) => `${location.file}#${name}`);
const directImporters = engine.query().files("src/core/legacy-store.ts").importedBy().all().items.map(({ location }) => location.file);
const barrelImporters = engine.query().files("src/core/index.ts").importedBy().all().items.map(({ location }) => location.file);

const output = {
  expectOk: verdict.ok,
  callerSites: calls.all().items.map(({ location, text }) => ({
    location: `${location.file}:${location.line}`,
    text,
  })),
  enclosingCallers,
  directImporters,
  barrelImporters,
  limits: verdict.limits,
};

process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
