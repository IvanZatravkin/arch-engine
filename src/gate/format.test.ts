import { describe, expect, it } from "@jest/globals";

import { finding } from "../core";
import { openEngine, typescript } from "../engine";
import { snapshotFromFiles } from "../snapshot";

import { formatCensus, limitCensus, runGate, type ScopedRule } from "./index";

const engine = openEngine(snapshotFromFiles({
  "src/app/a.ts": "export const a = 1;",
  "src/app/b.ts": "export const b = 2;",
  "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022" }, include: ["src"] }),
}), { providers: [typescript({ tsconfig: "tsconfig.json" })] });

const healthy: ScopedRule = {
  check: () => [],
  id: "healthy",
  scope: (query) => query.files("src/app/a.ts"),
};

const failing: ScopedRule = {
  check: () => [finding("failing", "src/app/b.ts", "violation", "why", "how")],
  id: "failing",
  scope: (query) => query.files("src/app/b.ts"),
};

describe("census flags and limiting", () => {
  it("flags a gating rule with new findings as new-findings and keeps it ahead of healthy rows when limited", () => {
    const census = runGate(engine, {
      gating: ["healthy", "failing"],
      rules: [healthy, failing],
    });
    const limited = limitCensus(census, 1);
    expect(limited.rules.map(({ id, flag }) => [id, flag])).toEqual([["failing", "new-findings"]]);
    expect(limited.failures).toEqual(["failing: 1 new finding(s)"]);
    const text = formatCensus(limited);
    expect(text).toContain("new-findings");
    expect(text).toContain("failing");
    expect(text).not.toMatch(/^healthy\s/m);
  });

  it("keeps coverage aligned with displayed rules and preserves the full stale count under a limit", () => {
    const outOfScope: ScopedRule = {
      check: () => [finding("out-of-scope", "src/app/a.ts", "outside", "why", "how")],
      id: "out-of-scope",
      scope: (query) => query.files("src/app/b.ts"),
    };
    const census = runGate(engine, {
      baseline: {
        entries: [
          { path: "src/old-1.ts", rule: "retired", what: "one" },
          { path: "src/old-2.ts", rule: "retired", what: "two" },
          { path: "src/old-3.ts", rule: "retired", what: "three" },
        ],
        file: "baseline.json",
      },
      gating: ["healthy", "out-of-scope"],
      rules: [healthy, outOfScope],
    });
    const limited = limitCensus(census, 1);
    const bModuleIds = engine.graph.entities("module")
      .filter(({ location }) => location.file === "src/app/b.ts")
      .map(({ id }) => id);
    expect(limited.rules.map(({ id }) => id)).toEqual(["out-of-scope"]);
    expect(limited.coverage.byRule.map(({ selector }) => selector)).toEqual(["out-of-scope"]);
    expect(limited.coverage.byRule[0]?.subjectKeys.modules).toEqual(bModuleIds);
    expect(limited.baseline?.stale).toHaveLength(1);
    expect(limited.baseline?.staleCount).toBe(3);
    expect(limited.truncated).toMatchObject({ byRule: 1, rules: 1, staleEntries: 2 });
    const text = formatCensus(limited);
    expect(text).toContain("3 entries, 3 stale");
    expect(text).toContain("2 more staleEntries");
  });

  it("bounds and aligns duplicate-selector coverage rows under a limit", () => {
    const base = runGate(engine, { gating: ["healthy", "failing"], rules: [healthy, failing] });
    const duplicate = {
      ...base,
      coverage: {
        ...base.coverage,
        byRule: base.coverage.byRule.map((entry) => ({ ...entry, selector: "r" })),
      },
      rules: base.rules.map((row) => ({ ...row, id: "r" })),
    };
    const bModuleIds = engine.graph.entities("module")
      .filter(({ location }) => location.file === "src/app/b.ts")
      .map(({ id }) => id);
    const limited = limitCensus(duplicate, 1);
    expect(limited.rules.map(({ id, flag }) => [id, flag])).toEqual([["r", "new-findings"]]);
    expect(limited.coverage.byRule).toHaveLength(1);
    expect(limited.coverage.byRule[0]?.subjectKeys.modules).toEqual(bModuleIds);
    expect(limited.truncated).toEqual({ byRule: 1, folders: 1, rules: 1 });
  });

  it("keeps earlier omissions when limiting a census more than once", () => {
    const census = runGate(engine, {
      baseline: {
        entries: [
          { path: "src/old-1.ts", rule: "retired", what: "one" },
          { path: "src/old-2.ts", rule: "retired", what: "two" },
          { path: "src/old-3.ts", rule: "retired", what: "three" },
        ],
        file: "baseline.json",
      },
      gating: ["healthy", "failing"],
      rules: [healthy, failing],
    });
    const once = limitCensus(census, 1);
    const twice = limitCensus(once, 1);
    expect(once.truncated).toEqual({ byRule: 1, folders: 1, rules: 1, staleEntries: 2 });
    expect(twice.truncated).toEqual(once.truncated);
    expect(formatCensus(twice)).toContain("Cut to the limit: 1 more byRule, 1 more folders, 1 more rules, 2 more staleEntries.");
  });
});
