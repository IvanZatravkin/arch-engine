import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "@jest/globals";

import { captureDirectory } from "./directory";
import { captureGit, runGitCapture } from "./git";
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

  it("passes gc/maintenance/fsmonitor/hooks safe flags and GIT_OPTIONAL_LOCKS=0 on capture and rev-parse", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "snapshot-git-flags-"));
    const binDir = fs.mkdtempSync(path.join(os.tmpdir(), "snapshot-git-bin-"));
    const logFile = path.join(binDir, "calls.log");
    const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    const savedPath = process.env.PATH ?? "";
    try {
      const git = (...args: string[]) => execFileSync(realGit, ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" }).trim();
      git("init", "-q");
      fs.writeFileSync(path.join(root, "a.ts"), "export const a = 1;");
      git("add", "-A");
      git("commit", "-q", "-m", "fixture");
      const wrapper = path.join(binDir, "git");
      fs.writeFileSync(wrapper, `#!/bin/sh\nprintf '%s\\t%s\\n' "$GIT_OPTIONAL_LOCKS" "$*" >> ${JSON.stringify(logFile)}\nexec ${JSON.stringify(realGit)} "$@"\n`, { mode: 0o755 });
      process.env.PATH = `${binDir}:${savedPath}`;
      expect(runGitCapture(root, ["rev-parse", "--show-toplevel"]).toString("utf8").trim()).toBe(fs.realpathSync(root));
      expect(captureGit(root, "HEAD").files["a.ts"]).toBe("export const a = 1;");
      const lines = fs.readFileSync(logFile, "utf8").trim().split("\n");
      expect(lines.length).toBeGreaterThanOrEqual(3);
      for (const line of lines) {
        const [locks, argv] = line.split("\t");
        expect(locks).toBe("0");
        expect(argv).toContain("-c core.fsmonitor=false");
        expect(argv).toContain("-c core.hooksPath=/dev/null");
        expect(argv).toContain("-c gc.auto=0");
        expect(argv).toContain("-c maintenance.auto=false");
      }
    } finally {
      process.env.PATH = savedPath;
      fs.rmSync(binDir, { recursive: true, force: true });
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("skips unselected dangling symlinks before reading link blobs in strict Git capture while rejecting selected broken links", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "snapshot-git-symlink-"));
    const binDir = fs.mkdtempSync(path.join(os.tmpdir(), "snapshot-git-symlink-bin-"));
    const batchLog = path.join(binDir, "cat-file.log");
    const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    const savedPath = process.env.PATH ?? "";
    try {
      const git = (...args: string[]) => execFileSync(realGit, ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" }).trim();
      git("init", "-q");
      fs.mkdirSync(path.join(root, "src"));
      fs.writeFileSync(path.join(root, "src/main.ts"), "export const main = 1;");
      fs.symlinkSync("missing.png", path.join(root, "sprite.png"));
      git("add", "-A");
      git("commit", "-q", "-m", "excluded-dangling-link");
      const mainOid = git("rev-parse", "HEAD:src/main.ts");
      const spriteOid = git("rev-parse", "HEAD:sprite.png");

      const wrapper = path.join(binDir, "git");
      fs.writeFileSync(wrapper, `#!/bin/sh
case " $* " in
  *" cat-file --batch "*)
    input="$(cat)"
    printf '%s\\n' "$input" >> ${JSON.stringify(batchLog)}
    printf '%s\\n' "$input" | exec ${JSON.stringify(realGit)} "$@"
    ;;
  *)
    exec ${JSON.stringify(realGit)} "$@"
    ;;
esac
`, { mode: 0o755 });
      process.env.PATH = `${binDir}:${savedPath}`;

      const fromGit = captureGit(root, "HEAD", { strict: true });
      const fromDirectory = captureDirectory(root, "HEAD", { strict: true });
      const readOids = fs.readFileSync(batchLog, "utf8");
      expect(readOids).toContain(mainOid);
      expect(readOids).not.toContain(spriteOid);
      expect(fromGit.files).toEqual({ "src/main.ts": "export const main = 1;" });
      expect(fromGit.links).toEqual({});
      expect(fromGit.uncaptured).toContainEqual({ kind: "symlink", path: "sprite.png", reason: "not-selected" });
      expect(fromGit.uncaptured.filter(({ path: entry }) => entry === "sprite.png"))
        .toEqual(fromDirectory.uncaptured.filter(({ path: entry }) => entry === "sprite.png"));
      expect(snapshotLimits(fromGit)).toEqual([{ kind: "symlink", path: "sprite.png", reason: "not-selected" }]);

      fs.symlinkSync("missing.ts", path.join(root, "src/broken.ts"));
      git("add", "-A");
      git("commit", "-q", "-m", "selected-dangling-link");
      expect(() => captureGit(root, "HEAD", { strict: true })).toThrow("Snapshot limit (symlink-not-followed): src/broken.ts");
    } finally {
      process.env.PATH = savedPath;
      fs.rmSync(binDir, { recursive: true, force: true });
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
