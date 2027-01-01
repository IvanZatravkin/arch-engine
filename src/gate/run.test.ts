import { describe, expect, it, jest } from "@jest/globals";

import { finding } from "../core";
import { openEngine, typescript } from "../engine";
import { snapshotFromFiles } from "../snapshot";

import { runGate, type GateConfig, type ScopedRule } from "./index";

const engine = openEngine(snapshotFromFiles({
  "src/app/a.ts": "export const a = 1;",
  "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022" }, include: ["src"] }),
}), { providers: [typescript({ tsconfig: "tsconfig.json" })] });

const sharedFinding = () => finding("color", "src/app/a.ts", "shared", "why", "how");

const selectorRule = (selector: string): ScopedRule => ({
  check: () => [sharedFinding()],
  id: "color",
  scope: (query) => query.files("src/app/a.ts"),
  selector,
});

const attribution = (rules: readonly ScopedRule[], gating: readonly string[], entries: NonNullable<GateConfig["baseline"]>["entries"]) => {
  const census = runGate(engine, {
    baseline: { entries, file: "baseline.json" },
    gating,
    rules,
  });
  return {
    bySelector: Object.fromEntries(
      [...census.rules]
        .sort((left, right) => left.id.localeCompare(right.id))
        .map((row) => [row.id, { accepted: row.findings.accepted, gating: row.gating, new: row.findings.new, stale: row.findings.stale }]),
    ),
    failures: census.failures,
  };
};

describe("shared baseline allocation order", () => {
  it("allocates shared exemptions and stale counts with gating selectors first regardless of rule order", () => {
    const reportOnly = selectorRule("color-a-report");
    const gating = selectorRule("color-z-gate");
    const entries = [
      { count: 1, path: "src/app/a.ts", rule: "color", what: "shared" },
      { count: 1, path: "src/gone.ts", rule: "color", what: "retired" },
    ];
    const expected = {
      bySelector: {
        "color-a-report": { accepted: 0, gating: false, new: 1, stale: 0 },
        "color-z-gate": { accepted: 1, gating: true, new: 0, stale: 1 },
      },
      failures: [],
    };
    expect(attribution([reportOnly, gating], ["color-z-gate"], entries)).toEqual(expected);
    expect(attribution([gating, reportOnly], ["color-z-gate"], entries)).toEqual(expected);
  });

  it("breaks ties between gating selectors deterministically regardless of rule order", () => {
    const first = selectorRule("color-a");
    const second = selectorRule("color-b");
    const entries = [{ count: 1, path: "src/app/a.ts", rule: "color", what: "shared" }];
    const expected = {
      bySelector: {
        "color-a": { accepted: 1, gating: true, new: 0, stale: 0 },
        "color-b": { accepted: 0, gating: true, new: 1, stale: 0 },
      },
      failures: ["color-b: 1 new finding(s)"],
    };
    expect(attribution([second, first], ["color-a", "color-b"], entries)).toEqual(expected);
    expect(attribution([first, second], ["color-a", "color-b"], entries)).toEqual(expected);
  });

  it("rejects duplicate effective selectors before executing rules regardless of config order", () => {
    const checkA = jest.fn(() => [finding("r", "src/app/a.ts", "x", "why", "how")]);
    const checkB = jest.fn(() => [
      finding("r", "src/app/a.ts", "x", "why", "how"),
      finding("r", "src/app/a.ts", "y", "why", "how"),
    ]);
    const ruleA: ScopedRule = { check: checkA, id: "r", scope: (query) => query.files("src/app/a.ts") };
    const ruleB: ScopedRule = { check: checkB, id: "r", scope: (query) => query.files("src/app/a.ts") };
    const config = {
      baseline: { entries: [{ path: "src/app/a.ts", rule: "r", what: "x" }], file: "baseline.json" },
      failOn: { fullyBaselined: true },
      gating: [],
    };
    expect(() => runGate(engine, { ...config, rules: [ruleA, ruleB] })).toThrow(/Duplicate gate rule selector\(s\): r\b/u);
    expect(() => runGate(engine, { ...config, rules: [ruleB, ruleA] })).toThrow(/Duplicate gate rule selector\(s\): r\b/u);
    expect(checkA).not.toHaveBeenCalled();
    expect(checkB).not.toHaveBeenCalled();
  });
});
