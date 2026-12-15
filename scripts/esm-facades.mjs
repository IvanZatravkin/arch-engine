import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

import { readPinnedRustGrammar, rustGrammarSource, rustGrammarShipped } from "./rust-grammar-asset.cjs";

const rustGrammar = readPinnedRustGrammar(new URL(`../${rustGrammarSource}`, import.meta.url));

const require = createRequire(import.meta.url);
mkdirSync(new URL("../dist/esm/", import.meta.url), { recursive: true });
for (const entry of ["core", "compat", "engine", "gate", "go", "python", "querying", "reporting", "rules", "rust", "snapshot", "testing", "wgsl"]) {
  const implementation = require(`../dist/cjs/${entry}/index.js`);
  const lines = [
    `import implementation from "../cjs/${entry}/index.js";`,
    ...Object.keys(implementation).sort().map((name) => `export const ${name} = implementation.${name};`),
    "",
  ];
  writeFileSync(new URL(`../dist/esm/${entry}.mjs`, import.meta.url), lines.join("\n"));
}
copyFileSync(new URL("../src/wgsl/naga_bridge.wasm", import.meta.url), new URL("../dist/cjs/wgsl/naga_bridge.wasm", import.meta.url));
writeFileSync(new URL(`../${rustGrammarShipped}`, import.meta.url), rustGrammar);
