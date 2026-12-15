import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const examples = [
  "01-worker-reachability",
  "02-rust-hot-loop",
  "03-wgsl-naga-helpers",
  "04-ts-barrel-alias-callers",
  "05-query-gallery",
  "06-cross-source",
];

for (const name of examples) {
  test(`example ${name} matches its committed expected output`, () => {
    const dir = path.join(root, "examples", name);
    const expected = JSON.parse(fs.readFileSync(path.join(dir, "expected.json"), "utf8"));
    const result = spawnSync(process.execPath, [path.join(dir, "run.mjs")], {
      cwd: root,
      encoding: "utf8",
      timeout: 60_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    const actual = JSON.parse(result.stdout);
    assert.deepEqual(actual, expected);
  });
}

test("the skill prints every gallery query as the gallery runs it", () => {
  const skill = fs.readFileSync(path.join(root, "skills/arch-engine-query/SKILL.md"), "utf8");
  const queries = JSON.parse(fs.readFileSync(path.join(root, "examples/05-query-gallery/queries.json"), "utf8"));
  for (const [id, steps] of Object.entries(queries)) {
    assert.ok(skill.includes(`(\`${id}\`) | \`${JSON.stringify(steps)}\` |`), id);
  }
});

test("the README and skill document both captured-evidence recipes and their callable scope", () => {
  const readme = fs.readFileSync(path.join(root, "README.md"), "utf8");
  const skill = fs.readFileSync(path.join(root, "skills/arch-engine-query/SKILL.md"), "utf8");
  for (const document of [readme, skill]) {
    assert.ok(document.includes("--history-base BASE --rev HEAD"));
    assert.ok(document.includes("--profile"));
    assert.ok(document.includes("TypeScript/JavaScript"));
    assert.ok(document.includes("not-collected"));
  }
  assert.ok(readme.includes("src/hot.ts:3  calls drawFrame"));
  assert.ok(readme.includes("revision must match"));
});

const readmeQueries = [
  {
    command: `node dist/cjs/cli/main.js query --dir examples/04-ts-barrel-alias-callers/fixtures \\
  '{"v":1,"steps":[["files","src/**"],["sites",{"kind":"call","target":{"name":"saveDraft","file":"src/core/legacy-store.ts"}}]]}'`,
    places: ["src/app/direct.ts:4", "src/app/via-barrel.ts:6"],
  },
  {
    command: `node dist/cjs/cli/main.js query --dir examples/05-query-gallery/fixtures \\
  '{"v":1,"steps":[["files","crates/bus/src/**"],["importedBy"]]}'`,
    places: ["crates/render/src/lib.rs:1"],
  },
];

test("the packed package resolves its documentation links and answers the README's queries", () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "arch-engine-pack-"));
  try {
    const run = (command, args, cwd) => {
      const result = spawnSync(command, args, { cwd, encoding: "utf8", timeout: 60_000 });
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
      return result.stdout;
    };
    run("pnpm", ["pack", "--pack-destination", temporary], root);
    const [tarball] = fs.readdirSync(temporary);
    run("tar", ["-xzf", tarball], temporary);
    const packed = path.join(temporary, "package");
    fs.symlinkSync(path.join(root, "node_modules"), path.join(temporary, "node_modules"), "dir");

    for (const document of ["README.md", "skills/arch-engine-query/SKILL.md", "docs/reference.md"]) {
      const text = fs.readFileSync(path.join(packed, document), "utf8");
      for (const [, target] of text.matchAll(/\]\((?!https?:|#)([^)#]+)(?:#[^)]*)?\)/gu)) {
        assert.ok(fs.existsSync(path.resolve(packed, path.dirname(document), target)), `${document} -> ${target}`);
      }
    }

    const readme = fs.readFileSync(path.join(packed, "README.md"), "utf8");
    const demo = "node examples/06-cross-source/run.mjs";
    assert.ok(readme.includes(demo));
    assert.deepEqual(JSON.parse(run("sh", ["-c", demo], packed)),
      JSON.parse(fs.readFileSync(path.join(packed, "examples/06-cross-source/expected.json"), "utf8")));
    for (const { command, places } of readmeQueries) {
      assert.ok(readme.includes(command), command);
      const answer = JSON.parse(run("sh", ["-c", command], packed));
      assert.deepEqual(answer.items.map(({ location }) => `${location.file}:${location.line}`), places);
    }
  } finally {
    fs.rmSync(temporary, { force: true, recursive: true });
  }
});
