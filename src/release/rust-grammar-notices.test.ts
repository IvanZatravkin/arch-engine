import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "@jest/globals";

const { verifyRustGrammarAsset } = require("../../scripts/generate-third-party-notices.cjs") as {
  verifyRustGrammarAsset(root: string): void;
};

const upstream = path.resolve(__dirname, "../../src/rust/tree-sitter-rust.wasm");

describe("bundled Rust grammar", () => {
  it("rejects corrupt source bytes in the asset build", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "rust-grammar-build-"));
    try {
      mkdirSync(path.join(root, "scripts"), { recursive: true });
      mkdirSync(path.join(root, "src/rust"), { recursive: true });
      for (const script of ["esm-facades.mjs", "rust-grammar-asset.cjs", "tree-sitter-grammar-assets.cjs"]) {
        copyFileSync(path.resolve(__dirname, "../../scripts", script), path.join(root, "scripts", script));
      }
      writeFileSync(path.join(root, "src/rust/tree-sitter-rust.wasm"), "wrong bytes");
      const result = spawnSync(process.execPath, [path.join(root, "scripts/esm-facades.mjs")], { encoding: "utf8" });
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/unexpected SHA-256/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("requires both shipped copies to match the pinned upstream digest", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "rust-grammar-notice-"));
    const source = path.join(root, "src/rust/tree-sitter-rust.wasm");
    const shipped = path.join(root, "dist/cjs/rust/tree-sitter-rust.wasm");
    mkdirSync(path.dirname(source), { recursive: true });
    mkdirSync(path.dirname(shipped), { recursive: true });
    try {
      copyFileSync(upstream, source);
      copyFileSync(upstream, shipped);
      verifyRustGrammarAsset(root);

      writeFileSync(source, "wrong bytes");
      writeFileSync(shipped, "wrong bytes");
      expect(() => verifyRustGrammarAsset(root)).toThrow(/unexpected SHA-256/);

      copyFileSync(upstream, source);
      copyFileSync(upstream, shipped);
      writeFileSync(shipped, "truncated");
      expect(() => verifyRustGrammarAsset(root)).toThrow(/unexpected SHA-256/);
      rmSync(shipped);
      expect(() => verifyRustGrammarAsset(root)).toThrow(/Both source and shipped/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
