import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, jest } from "@jest/globals";

import { OWNERS_END, OWNERS_START } from "../rules";
import { runOwners } from "./owners";
import { writeGuideAtomically } from "./owners-fs";

const tempDirs: string[] = [];

const makeRepo = (files: Readonly<Record<string, string>>): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "arch-owners-cli-"));
  tempDirs.push(dir);
  for (const [relative, content] of Object.entries(files)) {
    const full = path.join(dir, relative);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
  return dir;
};

const git = (cwd: string, args: readonly string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const initRepo = (files: Readonly<Record<string, string>>): string => {
  const dir = makeRepo(files);
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.name", "Test"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["add", "."]);
  git(dir, ["commit", "-m", "initial"]);
  return dir;
};

const invoke = async (argv: readonly string[]): Promise<{ code: number; stdout: string; stderr: string }> => {
  let stdout = "";
  let stderr = "";
  const outSpy = jest.spyOn(process.stdout, "write").mockImplementation((chunk) => { stdout += String(chunk); return true; });
  const errSpy = jest.spyOn(process.stderr, "write").mockImplementation((chunk) => { stderr += String(chunk); return true; });
  try {
    const code = await runOwners(argv);
    return { code, stdout, stderr };
  } finally {
    outSpy.mockRestore();
    errSpy.mockRestore();
  }
};

const manifest = (owners: unknown[]) => JSON.stringify({ version: 1, owners }, null, 2);

const baseOwner = {
  id: "resolve-target",
  intent: "Resolve target safely",
  scope: ["src/area/*.ts"],
  owner: { file: "src/area/owner.ts", export: "resolveTarget" },
  replaces: ["session.aliases"],
  allowlist: [{ file: "src/area/allowed.ts", reason: "Primes aliases." }],
  why: "One resolver enforces fail-closed origins.",
};

const baseFiles = {
  "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", strict: true } }),
  "src/area/owner.ts": "export interface Session { aliases(ids: string[]): string[]; }\nexport function resolveTarget(x: string): string { return x; }\n",
  "src/area/allowed.ts": "import type { Session } from './owner'; export const ok = (session: Session) => session.aliases([]);\n",
  "src/area/use.ts": "import { resolveTarget } from './owner'; export const u = resolveTarget('a');\n",
};

afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe("runOwners safety and git behavior", () => {
  it("refuses to replace an oversized or symlinked ARCHLENS.md and reports unsafe on --check", async () => {
    const dir = makeRepo({
      ...baseFiles,
      "arch-owners.json": manifest([baseOwner]),
      "src/area/ARCHLENS.md": `# hand\n${"x".repeat(8 * 1024 * 1024 + 10)}`,
    });
    const largeCheck = await invoke(["--dir", dir, "--check"]);
    expect(largeCheck.code).toBe(1);
    expect(largeCheck.stderr).toContain("skipped by capture");

    const largeSync = await invoke(["--dir", dir]);
    expect(largeSync.code).toBe(1);
    expect(fs.statSync(path.join(dir, "src/area/ARCHLENS.md")).size).toBeGreaterThan(8 * 1024 * 1024);

    fs.writeFileSync(path.join(dir, "arch-owners.json"), manifest([]), "utf8");
    const orphanLargeCheck = await invoke(["--dir", dir, "--check"]);
    expect(orphanLargeCheck.code).toBe(1);
    expect(orphanLargeCheck.stderr).toContain("skipped by capture");

    const outside = makeRepo({ "note.md": "outside" });
    const linkDir = makeRepo({ ...baseFiles, "arch-owners.json": manifest([baseOwner]) });
    fs.symlinkSync(path.join(outside, "note.md"), path.join(linkDir, "src/area/ARCHLENS.md"));
    const linkSync = await invoke(["--dir", linkDir]);
    expect(linkSync.code).toBe(1);
    expect(fs.readFileSync(path.join(outside, "note.md"), "utf8")).toBe("outside");
  });

  it("refuses malformed markers, hard-linked targets, and concurrent edits without corrupting files", async () => {
    const malformed = `# src/area\n\n${OWNERS_START}\nuser notes\n${OWNERS_START}\ngenerated\n${OWNERS_END}\n`;
    const badDir = makeRepo({ ...baseFiles, "arch-owners.json": manifest([]), "src/area/ARCHLENS.md": malformed });
    expect((await invoke(["--dir", badDir, "--check"])).code).toBe(1);
    const badSync = await invoke(["--dir", badDir]);
    expect(badSync.code).toBe(1);
    expect(badSync.stderr).toContain("Malformed owners markers");
    expect(fs.readFileSync(path.join(badDir, "src/area/ARCHLENS.md"), "utf8")).toBe(malformed);

    const hardDir = makeRepo({ ...baseFiles, "arch-owners.json": manifest([baseOwner]), "src/area/ARCHLENS.md": "# keep\n" });
    const copyPath = path.join(hardDir, "other.md");
    fs.linkSync(path.join(hardDir, "src/area/ARCHLENS.md"), copyPath);
    const hardCheck = await invoke(["--dir", hardDir, "--check"]);
    expect(hardCheck.code).toBe(1);
    expect(hardCheck.stderr).toContain("hard-linked");
    expect((await invoke(["--dir", hardDir])).code).toBe(1);
    expect(fs.readFileSync(copyPath, "utf8")).toBe("# keep\n");

    const raceDir = makeRepo({ "src/area/ARCHLENS.md": "# concurrent edit\n" });
    expect(() => writeGuideAtomically(raceDir, "src/area", "src/area/ARCHLENS.md", "# original\n", "# generated\n")).toThrow(/changed during collection/u);
    expect(fs.readFileSync(path.join(raceDir, "src/area/ARCHLENS.md"), "utf8")).toBe("# concurrent edit\n");
    expect(fs.readdirSync(path.join(raceDir, "src/area"))).toEqual(["ARCHLENS.md"]);
  });

  it("reports incomplete analysis plainly in Python-only trees and rejects --check --eslint", async () => {
    const pyDir = makeRepo({ "app.py": "print('hi')\n", "arch-owners.json": manifest([]) });
    const plain = await invoke(["--dir", pyDir, "--advisory"]);
    expect(plain.code).toBe(0);
    expect(plain.stdout).toContain("incomplete");
    expect(plain.stdout.trim()).not.toBe("advisory: 0 findings");
    expect(plain.stderr).toContain("INCOMPLETE:");

    const jsonOut = await invoke(["--dir", pyDir, "--advisory", "--json"]);
    expect(jsonOut.code).toBe(0);
    const parsed = JSON.parse(jsonOut.stdout) as { incomplete: boolean; limits: { detail: string }[] };
    expect(parsed.incomplete).toBe(true);
    expect(parsed.limits.length).toBeGreaterThan(0);

    const conflict = await invoke(["--dir", pyDir, "--check", "--eslint"]);
    expect(conflict.code).toBe(2);
    expect(conflict.stderr).toContain("--eslint cannot be combined");
  });

  it("matches git diff paths to snapshot paths when --dir points at a subdirectory", async () => {
    const repo = initRepo({
      "packages/p/tsconfig.json": baseFiles["tsconfig.json"],
      "packages/p/arch-owners.json": manifest([baseOwner]),
      "packages/p/src/area/owner.ts": baseFiles["src/area/owner.ts"],
      "packages/p/src/area/allowed.ts": baseFiles["src/area/allowed.ts"],
      "packages/p/src/area/use.ts": baseFiles["src/area/use.ts"],
    });
    fs.writeFileSync(
      path.join(repo, "packages/p/src/area/use.ts"),
      "import type { Session } from './owner'; export const bypass = (s: Session) => s.aliases([]);\n",
      "utf8",
    );
    const run = await invoke(["--dir", path.join(repo, "packages/p"), "--advisory", "--base", "HEAD"]);
    expect(run.code).toBe(0);
    expect(run.stdout).toContain("src/area/use.ts:1");
  });

  it("requires explicit --config when --rev lacks arch-owners.json and identifies the external policy", async () => {
    const dir = initRepo(baseFiles);
    const rev = git(dir, ["rev-parse", "HEAD"]);
    const external = path.join(dir, "arch-owners.json");
    fs.writeFileSync(external, manifest([baseOwner]), "utf8");

    const missing = await invoke(["--repo", dir, "--rev", rev, "--check"]);
    expect(missing.code).toBe(2);
    expect(missing.stderr).toContain("not found at revision");

    const explicit = await invoke(["--repo", dir, "--rev", rev, "--config", external, "--advisory"]);
    expect(explicit.code).toBe(0);
    expect(explicit.stderr).toContain("external policy");
  });

  it("diffs working tree against --base HEAD and diffs topic --rev against --base while HEAD stays on main", async () => {
    const dir = initRepo({ ...baseFiles, "arch-owners.json": manifest([baseOwner]) });
    fs.writeFileSync(
      path.join(dir, "src/area/local.ts"),
      "import type { Session } from './owner'; export const hit = (session: Session) => { const s = session; return s.aliases([]); };\n",
      "utf8",
    );
    const localRun = await invoke(["--dir", dir, "--advisory", "--base", "HEAD"]);
    expect(localRun.code).toBe(0);
    expect(localRun.stdout).toContain("src/area/local.ts:1");

    fs.unlinkSync(path.join(dir, "src/area/local.ts"));
    git(dir, ["checkout", "-b", "topic"]);
    fs.writeFileSync(
      path.join(dir, "src/area/topic.ts"),
      "import type { Session } from './owner'; export const hit = (session: Session) => session.aliases([]);\n",
      "utf8",
    );
    git(dir, ["add", "src/area/topic.ts"]);
    git(dir, ["commit", "-m", "topic bypass"]);
    git(dir, ["checkout", "main"]);
    const topicRun = await invoke(["--repo", dir, "--rev", "topic", "--advisory", "--base", "main"]);
    expect(topicRun.code).toBe(0);
    expect(topicRun.stdout).toContain("src/area/topic.ts:1");
  });

  it("detects drift and removes only stale managed sections when owners is emptied", async () => {
    const dir = makeRepo({
      ...baseFiles,
      "arch-owners.json": manifest([]),
      "src/area/ARCHLENS.md": `# src/area\n\n${OWNERS_START}\nstale\n${OWNERS_END}\n\n## Keep\nHandwritten.\n`,
    });
    const check = await invoke(["--dir", dir, "--check"]);
    expect(check.code).toBe(1);
    expect(check.stderr).toContain("DRIFT src/area/ARCHLENS.md");

    const sync = await invoke(["--dir", dir]);
    expect(sync.code).toBe(0);
    const after = fs.readFileSync(path.join(dir, "src/area/ARCHLENS.md"), "utf8");
    expect(after).toBe("# src/area\n\n## Keep\nHandwritten.\n");
    expect((await invoke(["--dir", dir, "--check"])).code).toBe(0);
  });

  it("refuses non-canonical manifest paths before creating directories through symlinks", async () => {
    const outside = makeRepo({});
    const dir = makeRepo({
      ...baseFiles,
      "arch-owners.json": manifest([{ ...baseOwner, scope: ["missing/../linked/sub/*.ts"] }]),
    });
    fs.symlinkSync(outside, path.join(dir, "linked"));
    const sync = await invoke(["--dir", dir]);
    expect(sync.code).toBe(2);
    expect(sync.stderr).toMatch(/canonical relative path/u);
    expect(fs.existsSync(path.join(outside, "sub"))).toBe(false);
    for (const bad of ["/abs/file.ts", "src/./file.ts", "src\\area\\file.ts"]) {
      fs.writeFileSync(path.join(dir, "arch-owners.json"), manifest([{ ...baseOwner, owner: { file: bad, export: "resolveTarget" } }]), "utf8");
      expect((await invoke(["--dir", dir])).code).toBe(2);
      fs.writeFileSync(path.join(dir, "arch-owners.json"), manifest([{ ...baseOwner, allowlist: [{ file: bad, reason: "x" }] }]), "utf8");
      expect((await invoke(["--dir", dir])).code).toBe(2);
    }
  });

  it("reports incomplete when TypeScript evidence analyses zero modules", async () => {
    const dir = makeRepo({
      "arch-owners.json": JSON.stringify({ version: 1, owners: [] }),
      "tsconfig.json": "{}",
      "dist/app.js": "export const built = 1;\n",
    });
    const plain = await invoke(["--dir", dir, "--advisory"]);
    expect(plain.code).toBe(0);
    expect(plain.stdout).toContain("incomplete");
    expect(plain.stdout).toMatch(/zero modules/iu);
    expect(plain.stderr).toMatch(/INCOMPLETE:.*zero modules/iu);

    const jsonOut = await invoke(["--dir", dir, "--advisory", "--json"]);
    expect(jsonOut.code).toBe(0);
    const parsed = JSON.parse(jsonOut.stdout) as { incomplete: boolean; limits: { detail: string }[] };
    expect(parsed.incomplete).toBe(true);
    expect(parsed.limits.some((limit) => /zero modules/iu.test(limit.detail))).toBe(true);
  });

  it("refuses reserved HTML comment markers in manifest text before writing guides", async () => {
    const dir = makeRepo({
      ...baseFiles,
      "arch-owners.json": manifest([{ ...baseOwner, why: `bad ${OWNERS_END}` }]),
    });
    const syncEnd = await invoke(["--dir", dir]);
    expect(syncEnd.code).toBe(2);
    expect(syncEnd.stderr).toMatch(/comment|marker/iu);
    expect(fs.existsSync(path.join(dir, "src/area/ARCHLENS.md"))).toBe(false);

    fs.writeFileSync(path.join(dir, "arch-owners.json"), manifest([{ ...baseOwner, intent: "note <!-- hidden -->" }]), "utf8");
    expect((await invoke(["--dir", dir])).code).toBe(2);
    expect(fs.existsSync(path.join(dir, "src/area/ARCHLENS.md"))).toBe(false);
  });
});
