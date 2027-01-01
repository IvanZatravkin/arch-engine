import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { clearStoreCache, openEngine, storeCacheKey, typescript } from "arch-engine/engine";
import { captureCpuProfile, captureGitHistory, captureGit, SnapshotFileSystem, withCapturedEvidence } from "arch-engine/snapshot";

const directory = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(directory, "../..");
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "arch-engine-cross-source-"));
const repo = path.join(fs.realpathSync(temporary), "repo space");
const cli = path.join(root, "dist/cjs/cli/main.js");
const recipe = (name) => path.join(directory, `${name}.json`);
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const historySteps = readJson(recipe("recent-churn"));
const hotpathSteps = readJson(recipe("hotpaths"));
const digest = (text) => createHash("sha256").update(text).digest("hex");
const summarize = (items) => items.map(({ location, name, attrs }) => ({
  file: location.file,
  line: location.line,
  name,
  churn: attrs?.churn,
  selfUs: attrs?.selfUs,
  totalUs: attrs?.totalUs,
}));
const git = (...args) => {
  const result = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
};
const cliQuery = (status, ...args) => {
  const result = spawnSync(process.execPath, [cli, "query", ...args], { cwd: root, encoding: "utf8", timeout: 60_000 });
  assert.ifError(result.error);
  assert.equal(result.status, status, result.stderr);
  return result.stdout ? JSON.parse(result.stdout) : undefined;
};

try {
  fs.cpSync(path.join(directory, "fixtures"), repo, { recursive: true });
  fs.rmSync(path.join(repo, "cpu-profile.json"));
  git("init", "-q");
  git("config", "user.name", "Example");
  git("config", "user.email", "example@example.invalid");
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");

  const write = (name, content) => fs.writeFileSync(path.join(repo, name), content);
  const commit = (message) => { git("add", "-A"); git("commit", "-qm", message); };
  git("branch", "side");
  write("old.ts", "export function drawFrame() { return 1; }\n");
  write("src/reused.txt", "discarded\n".repeat(12));
  commit("introduce files");
  const introduction = git("rev-parse", "HEAD");
  git("mv", "old.ts", "src/middle.ts");
  git("mv", "src/existing.ts", "src/distractor.ts");
  git("rm", "src/reused.txt");
  commit("rename files and delete old incarnation");
  git("mv", "src/middle.ts", "src/hot.ts");
  commit("complete rename chain");
  git("switch", "-q", "side");
  write("src/calm.ts", "export function idleFrame() { return 0; }\n");
  write("src/reused.txt", "new incarnation\n");
  write("src/image.bin", Buffer.from([0, 255, 1, 128]));
  commit("add independent files");
  git("switch", "-q", "-");
  git("merge", "-q", "--no-ff", "side", "-m", "merge independent files");
  write("src/hot.ts", "export function drawFrame() { return 1; }\n\nexport function renderFrame() { drawFrame(); }\n");
  write("src/distractor.ts", 'import { drawFrame as drawAlias } from "./hot";\nexport function drawFrame() { drawAlias(); }\n');
  commit("add callers");
  const head = git("rev-parse", "HEAD");

  const history = captureGitHistory(repo, base, head);
  const profileTemplate = fs.readFileSync(path.join(directory, "fixtures/cpu-profile.json"), "utf8");
  const profileTextAt = (sourceRoot) => profileTemplate.replaceAll("file:///recorded-root/", pathToFileURL(`${sourceRoot}${path.sep}`).href);
  const profileFile = path.join(temporary, "local.cpuprofile");
  fs.writeFileSync(profileFile, profileTextAt(repo));
  const profile = captureCpuProfile({ profile: profileFile, revision: head, sourceRoot: repo });
  const plain = captureGit(repo, head);
  const snapshot = withCapturedEvidence(plain, { history, profile });
  const provider = typescript({ tsconfig: "tsconfig.json" });
  const options = { providers: [provider] };
  const engine = openEngine(snapshot, options);
  const rankedFiles = engine.fromJSON(historySteps).all();
  const hotpaths = engine.fromJSON(hotpathSteps).inspect();
  const withoutEvidence = openEngine(plain, options);
  const missingHistory = withoutEvidence.fromJSON(historySteps).all();
  const missingProfile = withoutEvidence.fromJSON(hotpathSteps).all();

  assert.deepEqual(rankedFiles.items.map(({ kind, subkind, attrs }) => [kind, subkind, attrs.churn]),
    [["module", "production", 3], ["module", "production", 1], ["file", "txt", 1]]);
  assert.equal(rankedFiles.items[0].attrs.introducedAt, introduction);
  assert.deepEqual(hotpaths.touched.relations.map(({ to }) => to), Array(2).fill(hotpaths.selection[0].id));
  assert.equal(hotpaths.selection[1].name, "idleFrame");
  assert.equal(hotpaths.result.snapshot.profileRevisionBinding, "asserted");

  const duplicate = { ...provider, configKey: undefined, collect(files) {
    const collected = provider.collect(files);
    const module = collected.output.entities.find(({ kind, location }) => kind === "module" && location.file === "src/hot.ts");
    const declaration = hotpaths.selection[0];
    return { ...collected, output: { ...collected.output, entities: [...collected.output.entities,
      { ...module, id: "duplicate-hot-module" },
      { ...declaration, id: "duplicate-profile-row", kind: "extension", subkind: "cpu-profile-by-function",
        provider: "cpu-profile", attrs: { joinKey: declaration.id, selfUs: 1, totalUs: 1 } },
      { ...declaration, id: "orphan-profile-row", kind: "extension", subkind: "cpu-profile-by-function",
        provider: "cpu-profile", attrs: { joinKey: "missing-declaration", selfUs: 1, totalUs: 1 } },
    ] } };
  } };
  const ambiguous = openEngine(snapshot, { providers: [duplicate] });
  for (const [steps, names, ambiguity] of [
    [historySteps, ["calm.ts", "reused.txt"], /ambiguous in the head-file population/u],
    [{ v: 1, steps: hotpathSteps.steps.slice(0, -1) }, ["idleFrame", "renderFrame"], /ambiguous on the evidence side/u],
  ]) {
    const result = ambiguous.fromJSON(steps).all();
    assert.deepEqual(result.items.map(({ name }) => name), names);
    assert.ok(result.limits.some(({ kind, detail }) => kind === "not-collected" && ambiguity.test(detail)));
  }

  assert.ok(ambiguous.fromJSON(hotpathSteps).all().limits.some(({ detail }) => detail.includes("missing-declaration has no matching declaration")));
  const prefix = ["--repo", repo];
  const cliHistory = cliQuery(0, ...prefix, "--history-base", base, "--rev", head, `@${recipe("recent-churn")}`);
  const cliProfile = cliQuery(0, ...prefix, "--rev", head, "--profile", profileFile, "--inspect", `@${recipe("hotpaths")}`);
  assert.deepEqual(summarize(cliProfile.selection), summarize(hotpaths.selection));
  assert.deepEqual(summarize(cliProfile.result.items), summarize(hotpaths.result.items));
  const subtree = path.join(repo, "src");
  const scopedHistory = withCapturedEvidence(captureGit(subtree, head), { history: captureGitHistory(subtree, base, head) });
  const scopedRank = openEngine(scopedHistory, { providers: [] }).fromJSON(historySteps).all();
  const cliScopedRank = cliQuery(0, "--repo", subtree, "--history-base", base, "--rev", head, `@${recipe("recent-churn")}`);
  assert.deepEqual(cliScopedRank.items, scopedRank.items);
  assert.equal(cliScopedRank.items[0]?.attrs.introducedAt, introduction);
  assert.ok(cliScopedRank.limits.some(({ location, detail }) => location?.file === "image.bin" && detail.includes("binary")));
  cliQuery(2, ...prefix, "--profile", profileFile, `@${recipe("hotpaths")}`);
  cliQuery(1, ...prefix, "--rev", head, "--expect", "0", `@${recipe("hotpaths")}`);

  const recordedRoot = path.join(temporary, "recording", path.basename(repo));
  const relocatedFile = path.join(temporary, "relocated.cpuprofile");
  fs.writeFileSync(relocatedFile, profileTextAt(recordedRoot));
  const relocatedArgs = [...prefix, "--rev", head, "--profile", relocatedFile, "--inspect", `@${recipe("hotpaths")}`];
  const unbound = cliQuery(0, ...relocatedArgs);
  assert.deepEqual(unbound.selection, []);
  assert.ok(unbound.result.limits.some(({ detail }) => detail.includes("inside the captured source") && detail.includes("--source-root")));
  const rebound = cliQuery(0, ...relocatedArgs, "--source-root", recordedRoot);
  assert.deepEqual(summarize(rebound.selection), summarize(hotpaths.selection));

  const mapped = readJson(relocatedFile);
  for (const { callFrame } of mapped.nodes.filter(({ id }) => id === 3 || id === 5)) {
    Object.assign(callFrame, { url: "file:///capture/dist/hot.js?v=1", columnNumber: 3 });
  }
  const profileText = JSON.stringify(mapped);
  const map = JSON.stringify({ version: 3, sources: ["src/hot.ts"], mappings: "GAAM" });
  const manifest = path.join(temporary, "runtime.json");
  fs.writeFileSync(path.join(temporary, "cpu.json"), profileText);
  fs.writeFileSync(path.join(temporary, "hot.js.map"), map);
  fs.writeFileSync(manifest, JSON.stringify({ schemaVersion: 1, revision: head, sourceRoot: path.basename(repo), cpuProfilePath: "cpu.json", cpuProfileSha256: digest(profileText),
    bundles: [{ bundlePath: "bundle/hot.js", sourceMapPath: "hot.js.map", sourceMapSha256: digest(map) }] }));
  const capture = captureCpuProfile({ manifest });
  const cliMapped = cliQuery(0, ...prefix, "--runtime-manifest", manifest, "--inspect", `@${recipe("hotpaths")}`);
  assert.deepEqual(summarize(cliMapped.selection), summarize(hotpaths.selection));
  assert.equal(cliMapped.result.snapshot.profileRevisionBinding, "manifest");
  const capped = cliQuery(0, ...prefix, "--runtime-manifest", manifest, "--inspect", "--limit", "1", `@${recipe("hotpaths")}`);
  assert.deepEqual([capped.selection.length, capped.selectionTruncated, capped.result.items.length, capped.result.truncated], [1, 2, 1, 1]);
  const stale = cliQuery(0, ...prefix, "--rev", base, "--runtime-manifest", manifest, `@${recipe("hotpaths")}`);
  assert.equal(stale.items.length, 0);
  assert.ok(stale.limits.some(({ kind, detail }) => kind === "not-collected" && detail.includes("revision")));

  const provenance = new SnapshotFileSystem(plain).provenance;
  const plainKey = storeCacheKey(provenance, [provider]);
  const expectedKey = (v) => digest(JSON.stringify({
    dependencyTypes: "off", fingerprint: plain.fingerprint, providers: [provider.configKey], root: plain.root, v,
  }));
  assert.equal(plainKey, expectedKey(8));
  assert.notEqual(plainKey, expectedKey(7));
  const payloads = new Map();
  const cache = { get: (key) => payloads.get(key), set: (key, payload) => payloads.set(key, payload) };
  for (const extra of [{}, { cache }]) {
    clearStoreCache();
    const open = (evidence) => openEngine({ ...plain, evidence }, { ...options, ...extra });
    const answer = (evidence) => open(evidence).fromJSON(hotpathSteps).inspect();
    assert.deepEqual(summarize(answer({ history, profile: capture }).selection), summarize(hotpaths.selection));
    const unknownMap = { ...capture, maps: [{ ...capture.maps[0], text: '{"version":3,"sources":[],"mappings":"G"}' }] };
    const partial = answer({ history, profile: unknownMap });
    assert.deepEqual(partial.selection.map(({ name }) => name), ["idleFrame", "renderFrame"]);
    assert.ok(partial.result.limits.some(({ provider, kind, detail }) =>
      provider === "cpu-profile" && kind === "not-collected" && detail.includes("file:///capture/dist/hot.js")));
    const unsupported = answer({ history, profile: { ...capture, profile: JSON.stringify({
      nodes: [{ id: 1, callFrame: { url: "wasm://module", functionName: "run", lineNumber: 0, columnNumber: 0 } }],
      samples: [1], timeDeltas: [10],
    }) } });
    assert.deepEqual(unsupported.selection, []);
    assert.ok(unsupported.result.limits.some(({ kind, detail }) => kind === "not-collected" && detail.includes("wasm://module")));
    const emptyProfile = answer({ history, profile: { ...capture, profile: '{"nodes":[],"samples":[],"timeDeltas":[]}' } });
    assert.deepEqual(emptyProfile.selection, []);
    assert.deepEqual(emptyProfile.result.limits, []);
    const emptyHistory = open({ history: captureGitHistory(repo, head, head), profile: capture }).fromJSON(historySteps).all();
    assert.deepEqual([emptyHistory.items, emptyHistory.limits], [[], []]);
    const wrongSubject = openEngine({ ...plain, revision: base, evidence: { history, profile: capture } }, { ...options, ...extra });
    const staleHistory = wrongSubject.fromJSON(historySteps).all();
    assert.deepEqual(staleHistory.items, []);
    assert.ok(staleHistory.limits.some(({ provider, detail }) => provider === "git-history" && detail.includes("revision")));
  }
  assert.equal(payloads.size, 6);

  const inspectProfile = (text, sourceRoot) => openEngine(withCapturedEvidence(plain, {
    profile: { ...profile, profile: text, sourceRoot },
  }), options).fromJSON(hotpathSteps).inspect();
  const ambiguousRoot = inspectProfile(profileTextAt(path.join(recordedRoot, path.basename(repo))), path.basename(repo));
  assert.deepEqual(ambiguousRoot.selection, []);
  assert.ok(ambiguousRoot.result.limits.some(({ detail }) => detail.includes("inside the captured source")));
  const malformed = readJson(profileFile);
  malformed.nodes.find(({ id }) => id === 4).callFrame.lineNumber = -1;
  const invalid = inspectProfile(JSON.stringify(malformed), repo);
  assert.deepEqual(invalid.selection, []);
  assert.ok(invalid.result.limits.some(({ detail }) => detail.includes("lacks a complete")));
  process.stdout.write(`${JSON.stringify({
    history: summarize(rankedFiles.items),
    historyLimits: rankedFiles.limits.map(({ provider, detail }) => ({ provider, detail })),
    cliHistory: summarize(cliHistory.items),
    subtreeHistory: summarize(cliScopedRank.items),
    profile: summarize(hotpaths.selection ?? []),
    profileLimits: cliProfile.result.limits.filter(({ provider }) => provider === "cpu-profile")
      .map(({ kind, location }) => ({ kind, file: location?.file })),
    callers: summarize(hotpaths.result.items),
    missingHistory: missingHistory.limits.map(({ provider, kind }) => ({ provider, kind })),
    missingProfile: missingProfile.limits.filter(({ provider }) => provider === "cpu-profile").map(({ provider, kind }) => ({ provider, kind })),
    cliInspectHasSelection: Array.isArray(cliProfile.selection),
  }, null, 2)}\n`);
} finally {
  fs.rmSync(temporary, { force: true, recursive: true });
}
