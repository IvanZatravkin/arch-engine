import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { openEngine, rust, rustParserWasmPath, typescript, wgsl, yaml } from "arch-engine/engine";
import { runGate } from "arch-engine/gate";
import { captureDirectory, defaultCapture } from "arch-engine/snapshot";
import { createNagaOnlyWgslParser } from "arch-engine/wgsl";
import { Language, Parser } from "web-tree-sitter";

const require = createRequire(import.meta.url);
const directory = path.dirname(fileURLToPath(import.meta.url));
const queries = JSON.parse(fs.readFileSync(path.join(directory, "queries.json"), "utf8"));

await Parser.init();
const parser = new Parser();
parser.setLanguage(await Language.load(fs.readFileSync(rustParserWasmPath())));
const naga = createNagaOnlyWgslParser(
  fs.readFileSync(path.join(path.dirname(require.resolve("arch-engine/wgsl")), "naga_bridge.wasm")),
  "example-naga",
);

const snapshot = captureDirectory(path.join(directory, "fixtures"), "query-gallery", {
  capture: (file) => defaultCapture(file) || /\.(rs|toml|wgsl|ya?ml)$/u.test(file),
});
const open = (compose) => openEngine(snapshot, {
  cache: false,
  providers: [
    typescript({ tsconfig: "tsconfig.json" }),
    rust({ parser, parserKey: "example-rust" }),
    wgsl({ parser: naga, compose }),
    yaml(),
  ],
});

const describe = ({ items, limits }) => ({
  items: items.map(({ location, name, text }) => [`${location.file}:${location.line}`, name ?? text].filter(Boolean).join(" ")),
  limits: [...new Set(limits.map(({ kind }) => kind))],
});

const engine = open();
const answers = Object.fromEntries(Object.entries(queries).map(([id, steps]) => [id, describe(engine.fromJSON(steps).all())]));

// A shader that relies on a shared preamble does not parse alone; a compose rule supplies the preamble.
const tint = [["files", "shaders/tint.wgsl"], ["declarations", { kind: "function" }]];
const composition = {
  alone: describe(engine.fromJSON(tint).all()),
  composed: describe(open([{ shaders: ["shaders/tint.wgsl"], preamble: ["shaders/preamble/palette.wgsl"] }]).fromJSON(tint).all()),
};

const gate = require("./gate.cjs");
const census = runGate(engine, gate);
const renamed = runGate(engine, {
  ...gate,
  rules: gate.rules.map((rule) => ({
    ...rule,
    anchors: { write: (query) => query.files("src/store/db.ts").declarations({ name: "saveRecord" }) },
  })),
});
const requiredAnchor = {
  flag: census.rules[0].flag,
  failures: census.failures,
  renamedFlag: renamed.rules[0].flag,
  renamedFailures: renamed.failures,
};

process.stdout.write(`${JSON.stringify({ answers, composition, requiredAnchor }, null, 2)}\n`);
