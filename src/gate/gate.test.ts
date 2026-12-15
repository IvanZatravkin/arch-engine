import { describe, expect, it } from "@jest/globals";

import { collectArchitectureFacts, finding } from "../core";
import { engineExtension, openEngine, rust, typescript, unavailable } from "../engine";
import { defineFactKey, sourceTreeQuery } from "../querying";
import { snapshotFromFiles } from "../snapshot";
import { loadParser } from "../engine/navigation.fixture";

import { formatCensus, limitCensus, matchBaseline, runGate, type GateConfig, type GateRule, type ScopedRule } from "./index";

const snapshot = snapshotFromFiles({
  "crates/tool/src/lib.rs": "pub fn run() {}",
  "src/app/format.ts": "export const format = (value: string) => value.trim();",
  "src/app/main.ts": "import { format } from \"./format\";\nimport { read } from \"../lib/read\";\nexport const main = () => format(read());",
  "src/lib/read.ts": "export const read = () => \" x \";",
  "src/lib/unused.ts": "export const unused = 1;",
  "src/orphan/lonely.ts": "export const lonely = 2;",
  "tsconfig.json": JSON.stringify({ compilerOptions: { module: "CommonJS", moduleResolution: "Node", strict: true, target: "ES2022" }, include: ["src"] }),
});
const engine = openEngine(snapshot, { providers: [typescript({ tsconfig: "tsconfig.json" }), unavailable("rust", "no parser here")] });

const rule = (id: string, scope: ScopedRule["scope"], extra: Partial<ScopedRule> = {}): ScopedRule => ({
  check: () => [], id, scope, ...extra,
});
const app = (query: Parameters<ScopedRule["scope"]>[0]) => query.files("src/app/**");
const found = (id: string, file: string, what: string) => finding(id, file, what, "why", "how");

const steady = rule("steady", app, {
  // Reads consumers of read.ts, so main.ts and its import edge count as evidence, not as subjects.
  check: (_, view) => (view.query().files("src/lib/read.ts").importedBy().all().items.length === 1 ? [] : [found("steady", "src/app/main.ts", "x")]),
});
const accepted = [found("accepted-debt", "src/app/main.ts", "one"), found("accepted-debt", "src/app/format.ts", "two")];
const rules: readonly ScopedRule[] = [
  steady,
  rule("no-subjects", (query) => query.files("src/missing/**")),
  rule("no-target", app, { target: (query) => query.files("src/forbidden/**") }),
  rule("too-few", app, { minPopulation: 10 }),
  rule("watching", (query) => query.files("src/lib/**").declarations(), { check: () => [found("watching", "src/lib/read.ts", "seen")] }),
  rule("accepted-debt", (query) => query.files("src/app/**"), { check: () => accepted }),
  rule("old-debt", app),
  rule("wandering", app, { check: () => [found("wandering", "src/orphan/lonely.ts", "elsewhere")] }),
  rule("blind", (query) => query.files("crates/**")),
  rule("calls", (query) => query.files("src/app/main.ts").sites({ kind: "call" }).targets()),
];
const spare = rule("spare", app);
const legacy: GateRule = { id: "classic", legacy: (model) => (model.files.length === 5 ? [] : [found("classic", "src/app/main.ts", "no facts")]) };
const model = () => collectArchitectureFacts(snapshot, {
  layers: [], moduleKind: () => "production", queries: [sourceTreeQuery], rules: [() => []],
  sourceGlobs: ["src/**/*.ts"], sourceRoots: ["src"], tsConfigFilePath: "tsconfig.json",
});

const config: GateConfig = {
  baseline: {
    entries: [
      { path: "src/app/main.ts", rule: "accepted-debt", what: "one" },
      { path: "src/app/format.ts", rule: "accepted-debt", what: "two" },
      { path: "src/gone.ts", rule: "old-debt", what: "fixed long ago" },
    ],
    file: "baseline.json",
  },
  defined: [...rules, spare, legacy],
  gating: rules.map(({ id }) => id).filter((id) => id !== "watching"),
  rules: [...rules, legacy],
};
const census = runGate(engine, config, model);
const flagOf = (id: string) => census.rules.find((row) => row.id === id)?.flag;

describe("the census flags each state exactly once", () => {
  it("marks a scoped rule incomplete when a Rust parse failure hides declarations", async () => {
    const parser = await loadParser();
    const rustEngine = openEngine(snapshotFromFiles({
      "Cargo.toml": "[package]\nname = 'review'\nversion = '0.1.0'\n",
      "src/lib.rs": "pub mod good; pub mod broken;",
      "src/good.rs": "pub fn f() {}",
      "src/broken.rs": "pub fn f( {",
    }), { providers: [rust({ parser })] });
    const ruleWithParseGap = rule("rust-declaration", (query) => query.declarations({ name: "f" }));
    const census = runGate(rustEngine, { rules: [ruleWithParseGap], gating: ["rust-declaration"], failOn: { incomplete: true } });
    expect([census.rules[0]?.flag, census.rules[0]?.incomplete.scope, census.failures])
      .toEqual(["incomplete", true, ["rust-declaration: scope is incomplete; subjects could not be fully collected"]]);
  });

  it("separates a vacuous rule from a healthy one with zero findings", () => {
    expect(census.rules.map(({ id, flag }) => [id, flag])).toEqual([
      ["steady", "ok"], ["no-subjects", "empty-scope"], ["no-target", "empty-target"], ["too-few", "below-min-population"],
      ["watching", "report-only"], ["accepted-debt", "fully-baselined"], ["old-debt", "stale"], ["wandering", "outside-scope"],
      ["blind", "incomplete"], ["calls", "ok"], ["classic", "undeclared"], ["spare", "unregistered"],
    ]);
    const healthy = census.rules[0];
    expect([healthy.population, healthy.findings.new]).toEqual([2, 0]);
  });

  it("keeps the funnel, the target count and what an emptied step finds elsewhere", () => {
    const row = (id: string) => census.rules.find((each) => each.id === id);
    expect(row("no-subjects")?.funnel.map(({ label, count }) => [label, count])).toEqual([["files(\"src/missing/**\")", 0]]);
    expect(row("no-target")?.target?.count).toBe(0);
    expect(row("blind")?.notCollected[0]).toContain("rust collects no module facts");
    expect(row("wandering")?.findings.outsidePlaces).toEqual(["src/orphan/lonely.ts"]);
  });

  it("counts accepted and stale findings, and fails only on the gate's own rules", () => {
    expect(census.rules.find((row) => row.id === "accepted-debt")?.findings).toMatchObject({ accepted: 2, new: 0 });
    expect(census.baseline).toMatchObject({ entries: 3, stale: [{ rule: "old-debt", count: 1 }] });
    expect(census.failures).toEqual([
      "no-target: declared target matches nothing",
      "too-few: 2 subject(s), below the declared minimum 10", "wandering: 1 new finding(s)",
      "blind: scope is incomplete; subjects could not be fully collected",
    ]);
    expect(runGate(engine, { ...config, failOn: { fullyBaselined: true, stale: true } }, model).failures)
      .toEqual(expect.arrayContaining(["accepted-debt: every finding is baselined", "baseline: 1 stale entr(ies)"]));
    expect(flagOf("watching")).toBe("report-only");
    const reporting = runGate(engine, { ...config, gating: config.gating.filter((id) => id !== "no-target") }, model);
    expect(reporting.rules.find(({ id }) => id === "no-target")?.flag).toBe("empty-target");
    expect(reporting.failures).not.toContain("no-target: declared target matches nothing");
  });

  it("counts repeated object occurrences against the baseline at the runner", () => {
    const same = found("twice", "src/app/main.ts", "same");
    const repeated = rule("twice", app, { check: () => [same, same] });
    const result = runGate(engine, { rules: [repeated], gating: ["twice"], baseline: { file: "base", entries: [{ rule: "twice", path: "src/app/main.ts", what: "same" }] } });
    expect(result.rules[0]?.findings).toMatchObject({ accepted: 1, new: 1 });
    expect(result.failures).toEqual(["twice: 1 new finding(s)"]);
  });

  it("audits findings against final subjects", () => {
    const onlyA = rule("color", (query) => query.files("src/**").declarations({ name: "format" }), {
      selector: "color-a", check: () => [found("color", "src/lib/read.ts", "outside")],
    });
    const result = runGate(engine, { rules: [onlyA], gating: ["color-a"] });
    expect(result.rules.map(({ id, findings }) => [id, findings.outside, findings.outsidePlaces])).toEqual([
      ["color-a", 1, ["src/lib/read.ts"]],
    ]);
  });

  it("keeps same-id selectors separate across findings, definitions and coverage", () => {
    const onlyA = rule("color", (query) => query.files("src/app/format.ts").declarations({ name: "format" }), {
      selector: "color-a", check: () => [found("color", "src/app/format.ts", "gating")],
    });
    const onlyB = rule("color", (query) => query.files("src/lib/read.ts"), {
      selector: "color-b", check: () => [found("color", "src/lib/read.ts", "report-only")],
    });
    const definedCopy = { ...onlyA };
    const missingA = rule("color", app, { selector: "missing-a" });
    const missingB = rule("color", app, { selector: "missing-b" });
    const result = runGate(engine, {
      rules: [onlyA, onlyB], defined: [definedCopy, onlyB, missingA, missingB], gating: ["color-a"],
    });
    expect(result.rules.map(({ id, gating, findings }) => [id, gating, findings.outside, findings.new])).toEqual([
      ["color-a", true, 0, 1], ["color-b", false, 0, 1], ["missing-a", false, 0, 0], ["missing-b", false, 0, 0],
    ]);
    expect(result.failures).toEqual(["color-a: 1 new finding(s)"]);
    expect(result.coverage.byRule.map(({ selector }) => selector)).toEqual(["color-a", "color-b"]);
    expect(result.coverage.kinds.modules.reportOnlyOnly).toBe(1);
  });

  it("fails a positive mixed-provider scope by default and reports evidence and target limits separately", () => {
    const incomplete = rule("mixed-scope", (query) => query.declarations());
    const evidence = rule("rust-evidence", app, {
      check: (_, view) => { view.query().sites({ kind: "call" }).provider("rust").all(); return []; },
    });
    const target = rule("rust-target", app, { target: (query) => query.declarations().provider("rust") });
    const result = runGate(engine, { rules: [incomplete, evidence, target], gating: ["mixed-scope", "rust-evidence", "rust-target"] });
    expect(result.rules.map(({ id, population, incomplete: state }) => [id, population, state])).toEqual([
      ["mixed-scope", expect.any(Number), { scope: true, target: false, evidence: false }],
      ["rust-evidence", 2, { scope: false, target: false, evidence: true }],
      ["rust-target", 2, { scope: false, target: true, evidence: false }],
    ]);
    expect(result.rules[0]?.population).toBeGreaterThan(0);
    expect(result.rules.map(({ incompleteLimits }) => [
      incompleteLimits.scope.map(({ provider, kind, detail }) => [provider, kind, detail]),
      incompleteLimits.target.map(({ provider, kind, detail }) => [provider, kind, detail]),
      incompleteLimits.evidence.map(({ provider, kind, detail }) => [provider, kind, detail]),
    ])).toEqual([
      [[
        ["rust", "not-collected", "rust collects no declaration facts (step 1, declarations()), so an empty answer would not mean none exist"],
        ["rust", "not-collected", "no parser here"],
      ], [], []],
      [[], [], [
        ["rust", "not-collected", "rust collects no site:call facts (step 1, sites({\"kind\":\"call\"})), so an empty answer would not mean none exist"],
        ["rust", "not-collected", "no parser here"],
      ]],
      [[], [
        ["rust", "not-collected", "rust collects no declaration facts (step 1, declarations()), so an empty answer would not mean none exist"],
        ["rust", "not-collected", "no parser here"],
      ], []],
    ]);
    expect(result.failures).toContain("mixed-scope: scope is incomplete; subjects could not be fully collected");
    expect(result.failures).toEqual(["mixed-scope: scope is incomplete; subjects could not be fully collected"]);
    const optedIn = runGate(engine, { rules: [evidence, target], gating: ["rust-evidence", "rust-target"], failOn: { incomplete: true } });
    expect(optedIn.failures).toEqual(expect.arrayContaining([
      "rust-evidence: target or evidence is incomplete", "rust-target: target or evidence is incomplete",
    ]));
  });

  it("keeps ordinary TypeScript gating rules complete when an extension reports an uncaptured limit", () => {
    const key = defineFactKey<string>("limited-ext");
    const extension = engineExtension({ key, collect: () => [] }, () => ({
      entities: [], families: ["extension"], relations: [],
      limits: [{ detail: "extension input was not captured", kind: "uncaptured", provider: "typescript" }],
    }));
    const extended = openEngine(snapshot, { providers: [typescript({ tsconfig: "tsconfig.json", extensions: [extension] })] });
    const tsRule = rule("ts-scope", (query) => query.files("src/**"));
    const extRule = rule("ext-scope", (query) => query.extensions());
    const result = runGate(extended, { rules: [tsRule, extRule], gating: ["ts-scope"] });
    expect(result.rules.map(({ id, flag, incomplete }) => [id, flag, incomplete.scope])).toEqual([
      ["ts-scope", "ok", false], ["ext-scope", "incomplete", true],
    ]);
    expect(result.failures).toEqual([]);
  });

  it("fails fully baselined rules independently of their display flag", () => {
    const acceptedLegacy: GateRule = { id: "accepted-legacy", legacy: () => [found("accepted-legacy", "src/app/main.ts", "existing")] };
    const result = runGate(engine, {
      rules: [acceptedLegacy], gating: ["accepted-legacy"], failOn: { fullyBaselined: true },
      baseline: { file: "base", entries: [{ rule: "accepted-legacy", path: "src/app/main.ts", what: "existing" }] },
    }, model);
    expect(result.rules[0]?.flag).toBe("undeclared");
    expect(result.failures).toContain("accepted-legacy: every finding is baselined");
  });

  it("marks resolution evidence incomplete on unresolved imports and fails when failOn.incomplete is set", () => {
    const partial = openEngine(snapshotFromFiles({
      "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022" }, include: ["src/**/*.ts"] }),
      "src/worker/job.ts": "import { step } from '../shared/bridge'; export const run = () => step();",
      "src/shared/bridge.ts": "import './missing-dom'; export const step = () => 1;",
      "src/dom/view.ts": "export const view = 1;",
    }), { cache: false, providers: [typescript({ tsconfig: "tsconfig.json" })] });
    const reach = rule("reach", (query) => query.files("src/worker/**"), {
      check: (_, view) => { view.query().files("src/worker/**").reachable().files("src/dom/**").all(); return []; },
    });
    const gated = runGate(partial, { rules: [reach], gating: ["reach"], failOn: { incomplete: true } });
    expect([gated.rules[0]?.flag, gated.rules[0]?.incomplete, gated.failures]).toEqual([
      "incomplete", { scope: false, target: false, evidence: true }, ["reach: target or evidence is incomplete"],
    ]);
  });
});

describe("graph coverage", () => {
  it("counts what rules select or read, per kind, by gate and by folder", () => {
    const { kinds, uncovered, folders } = census.coverage;
    expect(kinds.modules).toEqual({ covered: 4, reportOnlyOnly: 1, total: 5 });
    // Only steady's evidence query walks main to read; nothing walks main to format, though both modules are selected.
    expect(kinds.importEdges).toEqual({ covered: 1, reportOnlyOnly: 0, total: 2 });
    expect(kinds.callEdges.covered).toBeGreaterThan(0);
    expect(uncovered).toEqual([{ folder: "src/orphan", nodes: expect.any(Number) }]);
    expect(folders.find(({ folder }) => folder === "src/lib")?.modules).toEqual({ covered: 2, reportOnlyOnly: 1, total: 2 });
  });

  it("publishes the distinct subject and evidence identities and derives totals from their union", () => {
    const selected = rule("coverage", (query) => query.files("src/app/format.ts").declarations({ name: "format" }));
    const consulted = rule("coverage", app, {
      selector: "consulted", check: (_, view) => { view.query().files("src/lib/**").declarations().all(); return []; },
    });
    const result = runGate(engine, { rules: [selected, consulted], gating: ["coverage"] });
    const row = result.coverage.byRule.find(({ selector }) => selector === "coverage");
    const evidence = result.coverage.byRule.find(({ selector }) => selector === "consulted");
    const declarationIds = (files: readonly string[]) => engine.graph.entities("declaration")
      .filter(({ location }) => files.includes(location.file)).map(({ id }) => id).sort();
    expect(row?.subjectKeys.declarations).toHaveLength(1);
    expect(row?.evidenceKeys.declarations).toEqual([]);
    expect(row?.subjectKeys.declarations).toEqual(declarationIds(["src/app/format.ts"]));
    expect(evidence?.subjectKeys.declarations).toEqual([]);
    expect(evidence?.evidenceKeys.declarations).toEqual(declarationIds(["src/lib/read.ts", "src/lib/unused.ts"]));
    expect(new Set([...row?.subjectKeys.declarations ?? [], ...evidence?.evidenceKeys.declarations ?? []]).size).toBe(3);
    expect(result.coverage.kinds.declarations.covered).toBe(3);
  });

  it("does not count unresolved call relations outside the graph denominator", () => {
    const partial = openEngine(snapshotFromFiles({
      "src/a.ts": "export const a = () => missingCall();",
      "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022" }, include: ["src/**/*.ts"] }),
    }), { providers: [typescript({ tsconfig: "tsconfig.json" })] });
    const missingCall = rule("missing-call", (query) => query.files("src/a.ts").sites({ kind: "call", target: { name: "missingCall" } }));
    const coverage = runGate(partial, { rules: [missingCall], gating: ["missing-call"] }).coverage;
    expect(coverage.byRule[0]?.subjectKeys.callEdges).toEqual([]);
    expect(coverage.kinds.callEdges.total).toBe(0);
  });
});

describe("the shared baseline and the bounded output", () => {
  it("consumes one entry per finding", () => {
    const twice = [found("r", "a.ts", "x"), found("r", "a.ts", "x")];
    const match = matchBaseline(twice, [{ path: "a.ts", rule: "r", what: "x" }]);
    expect([match.accepted.length, match.fresh.length, match.stale.length]).toEqual([1, 1, 0]);
  });

  it("cuts healthy rows first and says what it cut", () => {
    const cut = limitCensus(census, 3);
    expect(cut.rules.map(({ flag }) => flag)).not.toContain("ok");
    expect(cut.truncated).toMatchObject({ rules: 9 });
    const text = formatCensus(cut);
    expect(text).toContain("Rules: 12 (9 gating, 1 unregistered)");
    expect(text).toContain("9 more rules");
    const many = runGate(engine, { rules: [rule("one", app), rule("two", app)], gating: [] });
    const limited = limitCensus(many, 1);
    expect(limited.coverage.byRule).toHaveLength(1);
    expect(limited.truncated).toMatchObject({ byRule: 1 });
  });
});
