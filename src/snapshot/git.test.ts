import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "@jest/globals";

import { captureGit } from "./git";
import { snapshotLimits } from "./snapshot";

describe("Git submodule inventory", () => {
  it("records gitlinks as uncaptured directory limits", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "snapshot-gitlink-"));
    try {
      fs.mkdirSync(path.join(root, "src"));
      fs.writeFileSync(path.join(root, "src/main.ts"), "export const main = 1;");
      const git = (...args: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" }).trim();
      git("init", "-q");
      git("add", "-A");
      git("commit", "-q", "-m", "fixture");
      const nestedCommit = git("rev-parse", "HEAD");
      git("update-index", "--add", "--cacheinfo", `160000,${nestedCommit},vendor/child`);
      git("commit", "-q", "-m", "gitlink");

      const snapshot = captureGit(root, "HEAD");
      expect(snapshotLimits(snapshot)).toContainEqual({ kind: "directory", path: "vendor/child", reason: "nested-repository" });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
