const { createHash } = require("node:crypto");
const { existsSync, readFileSync } = require("node:fs");
const path = require("node:path");

const TREE_SITTER_GRAMMAR_ASSETS = [
  {
    id: "tree-sitter-python",
    language: "python",
    packageName: "tree-sitter-python",
    version: "0.25.0",
    upstreamTag: "v0.25.0",
    licence: "MIT",
    copyright: "Copyright (c) 2016 Max Brunsfeld",
    wasmFile: "tree-sitter-python.wasm",
    licenseFile: "LICENSE.python.txt",
    sha256: "16108b50df4ee9a30168794252ab55e7c93bfc5765d7fa0aa3e335752c515f47",
    upstreamUrl: "https://github.com/tree-sitter/tree-sitter-python",
    wasmUrl: "https://github.com/tree-sitter/tree-sitter-python/releases/download/v0.25.0/tree-sitter-python.wasm",
  },
  {
    id: "tree-sitter-go",
    language: "go",
    packageName: "tree-sitter-go",
    version: "0.25.0",
    upstreamTag: "v0.25.0",
    licence: "MIT",
    copyright: "Copyright (c) 2014 Max Brunsfeld",
    wasmFile: "tree-sitter-go.wasm",
    licenseFile: "LICENSE.go.txt",
    sha256: "9504573f352b20be7f2f1911754d710622aedc15afff16d5ed8fb5645681aee7",
    upstreamUrl: "https://github.com/tree-sitter/tree-sitter-go",
    wasmUrl: "https://github.com/tree-sitter/tree-sitter-go/releases/download/v0.25.0/tree-sitter-go.wasm",
  },
  {
    id: "tree-sitter-ruby",
    language: "ruby",
    packageName: "tree-sitter-ruby",
    version: "0.23.1",
    upstreamTag: "v0.23.1",
    licence: "MIT",
    copyright: "Copyright (c) 2016 Rob Rix",
    wasmFile: "tree-sitter-ruby.wasm",
    licenseFile: "LICENSE.ruby.txt",
    sha256: "09a96427d7c72f0613ed470cd9812223fc4a91d6a9c025c0235cc6bd59ff96f4",
    upstreamUrl: "https://github.com/tree-sitter/tree-sitter-ruby",
    wasmUrl: "https://github.com/tree-sitter/tree-sitter-ruby/releases/download/v0.23.1/tree-sitter-ruby.wasm",
  },
];

const sourceGrammarDir = "src/tree-sitter/grammars";
const shippedGrammarDir = "dist/cjs/tree-sitter/grammars";

const readPinnedTreeSitterGrammar = (assetPath, expectedSha256, label) => {
  const bytes = readFileSync(assetPath);
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== expectedSha256) {
    throw new Error(`${label} grammar WASM asset ${assetPath} has unexpected SHA-256 ${digest}; expected ${expectedSha256}`);
  }
  return bytes;
};

const readTreeSitterLicense = (licensePath, expectedCopyright, label) => {
  const text = readFileSync(licensePath, "utf8");
  if (!text.includes(expectedCopyright)) {
    throw new Error(`${label} grammar licence ${licensePath} is missing expected copyright "${expectedCopyright}"`);
  }
  return text;
};

const verifyTreeSitterGrammarAssets = (root) => {
  for (const asset of TREE_SITTER_GRAMMAR_ASSETS) {
    const sourceWasm = path.join(root, sourceGrammarDir, asset.wasmFile);
    const shippedWasm = path.join(root, shippedGrammarDir, asset.wasmFile);
    if (!existsSync(sourceWasm) || !existsSync(shippedWasm)) {
      throw new Error(`Both source and shipped ${asset.language} grammar WASM assets are required to generate notices`);
    }
    readPinnedTreeSitterGrammar(sourceWasm, asset.sha256, asset.id);
    readPinnedTreeSitterGrammar(shippedWasm, asset.sha256, asset.id);
    const sourceLicense = path.join(root, sourceGrammarDir, asset.licenseFile);
    const shippedLicense = path.join(root, shippedGrammarDir, asset.licenseFile);
    if (!existsSync(sourceLicense) || !existsSync(shippedLicense)) {
      throw new Error(`Both source and shipped ${asset.language} grammar licence files are required to generate notices`);
    }
    readTreeSitterLicense(sourceLicense, asset.copyright, asset.id);
    readTreeSitterLicense(shippedLicense, asset.copyright, asset.id);
  }
};

module.exports = {
  TREE_SITTER_GRAMMAR_ASSETS,
  readPinnedTreeSitterGrammar,
  readTreeSitterLicense,
  shippedGrammarDir,
  sourceGrammarDir,
  verifyTreeSitterGrammarAssets,
};
