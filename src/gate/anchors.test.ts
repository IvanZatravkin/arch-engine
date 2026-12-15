import { expect, it, jest } from "@jest/globals";

import { finding } from "../core";
import { openEngine, typescript, unavailable } from "../engine";
import { snapshotFromFiles } from "../snapshot";

import { formatCensus, runGate, type ScopedRule } from "./index";

const engineWith = (declarations: string, rust = false) => openEngine(snapshotFromFiles({
  "src/worker.ts": "export const work = () => 1;",
  "src/dom/render.ts": declarations,
  ...(rust ? { "crates/ui/src/lib.rs": "pub fn render() {}" } : {}),
  "tsconfig.json": JSON.stringify({ include: ["src"] }),
}), { providers: [typescript({ tsconfig: "tsconfig.json" }), ...(rust ? [unavailable("rust", "no parser here")] : [])] });

const render = "export function render() {}";
const check = () => jest.fn<ScopedRule["check"]>(() => []);
const gateRule = (callback: ScopedRule["check"]): ScopedRule => ({
  id: "worker-no-render",
  scope: (q) => q.files("src/worker.ts"),
  target: (q) => q.files("src/dom/**"),
  anchors: { render: (q) => q.declarations({ name: "render" }) },
  check: callback,
});

it("passes each resolved anchor to the check and reports its location", () => {
  const callback = check();
  const rule = gateRule(callback);
  const census = runGate(engineWith(render), {
    rules: [{ ...rule, anchors: {
      ...rule.anchors,
      worker: (q) => q.declarations({ name: "work" }),
    } }],
    gating: [rule.id],
  });
  expect(census.failures).toEqual([]);
  expect(callback).toHaveBeenCalledTimes(1);
  expect(callback.mock.calls[0]?.[2]).toMatchObject({
    render: { name: "render", location: { file: "src/dom/render.ts", line: 1 } },
    worker: { name: "work", location: { file: "src/worker.ts", line: 1 } },
  });
  expect(census.rules[0]).toMatchObject({
    flag: "ok",
    anchors: [
      { name: "render", state: "resolved", count: 1, location: { file: "src/dom/render.ts", line: 1 } },
      { name: "worker", state: "resolved", count: 1, location: { file: "src/worker.ts", line: 1 } },
    ],
  });
  expect(formatCensus(census)).toMatch(/worker-no-render +render +resolved +1 +src\/dom\/render\.ts:1/u);
});

it.each([
  ["export function renamed() {}", 0, "anchor-missing"],
  ["export function render(value: string): void;\nexport function render(value: string) {}", 2, "anchor-ambiguous"],
])("fails a gating rule with %s", (source, count, state) => {
  const callback = check();
  const rule = gateRule(callback);
  const census = runGate(engineWith(source), { rules: [rule], gating: [rule.id] });
  expect(census.rules[0]).toMatchObject({ flag: state, target: { count: 1 }, anchors: [{ name: "render", state, count }] });
  expect(census.failures).toEqual([`worker-no-render: anchor 'render' matches ${count} items`]);
  expect(callback).not.toHaveBeenCalled();
});

it("fails on a partial anchor query even when one result is visible", () => {
  const callback = check();
  const rule = gateRule(callback);
  const census = runGate(engineWith(render, true), { rules: [rule], gating: [rule.id] });
  expect(census.rules[0]).toMatchObject({
    flag: "anchor-incomplete",
    anchors: [{ name: "render", state: "anchor-incomplete", count: 1 }],
  });
  expect(census.rules[0]?.anchors?.[0]?.limits).toContainEqual({
    kind: "not-collected", provider: "rust", detail: "no parser here",
  });
  expect(census.failures).toEqual(["worker-no-render: anchor 'render' is incomplete"]);
  expect(callback).not.toHaveBeenCalled();
});

it("reports invalid anchors without declaring unchecked baseline debt stale", () => {
  const callback = check();
  const rule = gateRule(callback);
  const debt = { rule: rule.id, path: "src/worker.ts", what: "worker debt" };
  callback.mockReturnValue([finding(debt.rule, debt.path, debt.what, "why", "how")]);
  const engine = engineWith("export function renamed() {}");
  const config = {
    rules: [rule],
    gating: [],
    failOn: { incomplete: true, stale: true },
    baseline: { file: "baseline.json", entries: [debt] },
  };
  const census = runGate(engine, config);
  expect(census.rules[0]).toMatchObject({
    anchors: [{ name: "render", state: "anchor-missing", count: 0, limits: [] }],
    findings: { stale: 0 },
  });
  expect(census.baseline?.stale).toEqual([]);
  expect(census.failures).toEqual([]);
  expect(callback).not.toHaveBeenCalled();

  const unrelated = { ...debt, rule: "retired-rule" };
  const withStaleDebt = runGate(engine, { ...config, baseline: { ...config.baseline, entries: [debt, unrelated] } });
  expect(withStaleDebt.baseline?.stale).toEqual([{ ...unrelated, count: 1 }]);
  expect(withStaleDebt.failures).toEqual(["baseline: 1 stale entr(ies)"]);
});
