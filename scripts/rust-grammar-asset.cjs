const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");

const rustGrammarSource = "src/rust/tree-sitter-rust.wasm";
const rustGrammarShipped = "dist/cjs/rust/tree-sitter-rust.wasm";
const rustGrammarSha256 = "24c89bd9252255e4aebbcbd7d2d308bd92c86dd95a130fdc80efa49577b8d738";

const readPinnedRustGrammar = (assetPath) => {
  const bytes = readFileSync(assetPath);
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== rustGrammarSha256) {
    throw new Error(`Rust grammar WASM asset ${assetPath} has unexpected SHA-256 ${digest}; expected ${rustGrammarSha256}`);
  }
  return bytes;
};

module.exports = { readPinnedRustGrammar, rustGrammarSource, rustGrammarShipped, rustGrammarSha256 };
