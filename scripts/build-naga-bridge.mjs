import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const targetDirectory = mkdtempSync(path.join(os.tmpdir(), "arch-engine-naga-bridge-"));
try {
  execFileSync("cargo", [
    "build", "--locked", "--manifest-path", "src/wgsl/naga-bridge/Cargo.toml",
    "--target", "wasm32-unknown-unknown", "--release", "--target-dir", targetDirectory,
  ], { cwd: root, stdio: "inherit" });
  copyFileSync(
    path.join(targetDirectory, "wasm32-unknown-unknown/release/arch_engine_wgsl_naga_bridge.wasm"),
    path.join(root, "src/wgsl/naga_bridge.wasm"),
  );
} finally {
  rmSync(targetDirectory, { force: true, recursive: true });
}
