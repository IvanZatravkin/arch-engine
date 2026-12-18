import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "@jest/globals";

import { getLanguage, treeSitterLanguageEntries } from "../languages";
import { RUST_PARSER_ASSET } from "../rust/wasm";

interface TreeSitterAsset {
  readonly id: string;
  readonly language: string;
  readonly packageName: string;
  readonly version: string;
  readonly upstreamTag: string;
  readonly licence: string;
  readonly copyright: string;
  readonly wasmFile: string;
  readonly licenseFile: string;
  readonly sha256: string;
}

const { rustGrammarSource, rustGrammarShipped, rustGrammarSha256 } = require("../../scripts/rust-grammar-asset.cjs") as {
  rustGrammarSource: string;
  rustGrammarShipped: string;
  rustGrammarSha256: string;
};
const { TREE_SITTER_GRAMMAR_ASSETS } = require("../../scripts/tree-sitter-grammar-assets.cjs") as {
  TREE_SITTER_GRAMMAR_ASSETS: readonly TreeSitterAsset[];
};
const { verifyTreeSitterGrammarAssets } = require("../../scripts/generate-third-party-notices.cjs") as {
  verifyTreeSitterGrammarAssets(root: string): void;
};

const rootDir = path.resolve(__dirname, "../..");
const sourceDir = path.join(rootDir, "src/tree-sitter/grammars");
const shippedDir = path.join(rootDir, "dist/cjs/tree-sitter/grammars");

const copyValidAssets = (root: string): void => {
  mkdirSync(path.join(root, "scripts"), { recursive: true });
  mkdirSync(path.join(root, "src/rust"), { recursive: true });
  mkdirSync(path.join(root, "src/tree-sitter/grammars"), { recursive: true });
  mkdirSync(path.join(root, "dist/cjs/tree-sitter/grammars"), { recursive: true });
  for (const script of ["esm-facades.mjs", "rust-grammar-asset.cjs", "tree-sitter-grammar-assets.cjs"]) {
    copyFileSync(path.join(rootDir, "scripts", script), path.join(root, "scripts", script));
  }
  copyFileSync(path.join(rootDir, "src/rust/tree-sitter-rust.wasm"), path.join(root, "src/rust/tree-sitter-rust.wasm"));
  for (const asset of TREE_SITTER_GRAMMAR_ASSETS) {
    for (const dir of ["src/tree-sitter/grammars", "dist/cjs/tree-sitter/grammars"]) {
      copyFileSync(path.join(sourceDir, asset.wasmFile), path.join(root, dir, asset.wasmFile));
      copyFileSync(path.join(sourceDir, asset.licenseFile), path.join(root, dir, asset.licenseFile));
    }
  }
};

describe("bundled tree-sitter grammars", () => {
  it("matches LANGUAGE_REGISTRY metadata and SHA-256 digests in source and dist", () => {
    const entries = treeSitterLanguageEntries();
    expect(entries.map(({ id }) => id)).toEqual(TREE_SITTER_GRAMMAR_ASSETS.map(({ language }) => language));
    for (const entry of entries) {
      const grammar = entry.grammar;
      expect(grammar).toBeDefined();
      const asset = TREE_SITTER_GRAMMAR_ASSETS.find(({ language }) => language === entry.id);
      expect(asset).toBeDefined();
      expect([
        asset!.id, asset!.packageName, asset!.version, asset!.upstreamTag,
        asset!.licence, asset!.copyright, asset!.wasmFile, asset!.sha256,
      ]).toEqual([
        grammar!.id, grammar!.packageName, grammar!.version, grammar!.upstreamTag,
        grammar!.licence, grammar!.copyright, grammar!.wasmFile, grammar!.sha256,
      ]);

      for (const dir of [sourceDir, shippedDir]) {
        const bytes = readFileSync(path.join(dir, grammar!.wasmFile));
        expect(createHash("sha256").update(bytes).digest("hex")).toBe(grammar!.sha256);
        expect(readFileSync(path.join(dir, asset!.licenseFile), "utf8")).toContain(grammar!.copyright);
      }
    }

    const rustGrammar = getLanguage("rust")?.grammar;
    expect(rustGrammar).toBeDefined();
    expect([
      rustGrammar!.packageName, rustGrammar!.version, rustGrammar!.upstreamTag,
      rustGrammar!.licence, rustGrammar!.wasmFile, rustGrammar!.sha256,
    ]).toEqual([
      RUST_PARSER_ASSET.package, RUST_PARSER_ASSET.version, RUST_PARSER_ASSET.tag,
      RUST_PARSER_ASSET.license, RUST_PARSER_ASSET.file, rustGrammarSha256,
    ]);
    for (const assetPath of [rustGrammarSource, rustGrammarShipped]) {
      const bytes = readFileSync(path.join(rootDir, assetPath));
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(rustGrammar!.sha256);
    }
  });

  it("rejects corrupt or missing tree-sitter grammar bytes in esm-facades and notice verification", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "ts-grammar-notice-"));
    try {
      copyValidAssets(root);
      verifyTreeSitterGrammarAssets(root);

      const target = TREE_SITTER_GRAMMAR_ASSETS[0]!;
      writeFileSync(path.join(root, "src/tree-sitter/grammars", target.wasmFile), "corrupt");
      const buildResult = spawnSync(process.execPath, [path.join(root, "scripts/esm-facades.mjs")], { encoding: "utf8" });
      expect(buildResult.status).toBe(1);
      expect(buildResult.stderr).toMatch(/unexpected SHA-256/u);
      expect(() => verifyTreeSitterGrammarAssets(root)).toThrow(/unexpected SHA-256/u);

      copyFileSync(path.join(sourceDir, target.wasmFile), path.join(root, "src/tree-sitter/grammars", target.wasmFile));
      writeFileSync(path.join(root, "dist/cjs/tree-sitter/grammars", target.wasmFile), "truncated");
      expect(() => verifyTreeSitterGrammarAssets(root)).toThrow(/unexpected SHA-256/u);

      rmSync(path.join(root, "dist/cjs/tree-sitter/grammars", target.wasmFile));
      expect(() => verifyTreeSitterGrammarAssets(root)).toThrow(/Both source and shipped/u);

      copyFileSync(path.join(sourceDir, target.wasmFile), path.join(root, "dist/cjs/tree-sitter/grammars", target.wasmFile));
      rmSync(path.join(root, "dist/cjs/tree-sitter/grammars", target.licenseFile));
      expect(() => verifyTreeSitterGrammarAssets(root)).toThrow(/licence files are required/u);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
