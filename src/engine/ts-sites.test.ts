import { describe, expect, it } from "@jest/globals";

import { snapshotFromFiles, type FactProvenance } from "../snapshot";
import { openEngine, typescript } from "./open";
import { Query } from "./query";
import type { Entity } from "./schema";
import { Store } from "./store";

const engineOf = (files: Readonly<Record<string, string>>) => openEngine(snapshotFromFiles({
  "tsconfig.json": JSON.stringify({ compilerOptions: { jsx: "preserve" } }),
  ...files,
}), { cache: false, providers: [typescript({ includeSymbolRelations: true, tsconfig: "tsconfig.json" })] });

describe("TypeScript JSX and call-literal sites", () => {
  it("records component JSX relations and keeps tag references while omitting intrinsic JSX sites", () => {
    const engine = engineOf({
      "src/view.tsx": [
        "declare const C: any;",
        "const component = <C />;",
        "const intrinsic = <div />;",
      ].join("\n"),
    });
    const jsx = engine.query().sites({ kind: "jsx" }).expect(1);
    const sites = engine.graph.entities("site");
    const jsxSite = sites.find(({ subkind }) => subkind === "jsx");
    const relations = engine.graph.relations(["jsx"]);

    expect(jsx.ok).toBe(true);
    expect(jsx.count).toBe(1);
    expect(jsxSite).toMatchObject({ location: { file: "src/view.tsx" }, text: "C" });
    expect(sites).toContainEqual(expect.objectContaining({ subkind: "reference", text: "C" }));
    expect(relations).toContainEqual(expect.objectContaining({ from: jsxSite?.id, kind: "jsx" }));
  });

  it("answers who renders a component with sources({ kind: \"jsx\" }) and keeps plain calls out", () => {
    const engine = engineOf({
      "src/Dialog.tsx": "export function Dialog(): any { return null; }\n",
      "src/app.tsx": [
        "import { Dialog } from \"./Dialog\";",
        "export const App = (): any => <Dialog />;",
        "export const direct = (): any => Dialog();",
      ].join("\n"),
    });
    const renderers = engine.query().declarations({ name: "Dialog" }).sources({ kind: "jsx" }).all();
    const callers = engine.query().declarations({ name: "Dialog" }).sources({ kind: "calls" }).all();
    const jsxSites = engine.query().sites({ kind: "jsx", target: { name: "Dialog" } }).all();
    const sitesByTarget = engine.query().sites({ target: { name: "Dialog" } }).all();
    const jsxTarget = engine.query().sites({ kind: "jsx", target: { name: "Dialog" } }).targets({ kind: "jsx" }).one();
    const genericTarget = engine.query().sites({ kind: "jsx", target: { name: "Dialog" } }).targets().one();

    expect(renderers.items[0]).toMatchObject({ kind: "site", subkind: "jsx", location: { file: "src/app.tsx", line: 2 } });
    expect(callers.items[0]).toMatchObject({ subkind: "call", location: { file: "src/app.tsx", line: 3 } });
    expect(jsxSites.items).toMatchObject([expect.objectContaining({ subkind: "jsx", text: "Dialog" })]);
    expect(sitesByTarget.items).toContainEqual(expect.objectContaining({ subkind: "jsx", text: "Dialog" }));
    expect([jsxTarget.name, genericTarget.id]).toEqual(["Dialog", jsxTarget.id]);
  });

  it("reports typed and generic JSX target counts as incomplete when the relation family is absent", () => {
    const provenance: FactProvenance = {
      dependencyTypes: "off", limits: [],
      snapshot: { fingerprint: "jsx-target-family", label: "jsx-target-family", root: "/repo", source: "memory" },
    };
    const site: Entity = {
      certainty: "syntax", id: "jsx:site:src/app.tsx#Dialog@1:1", kind: "site",
      location: { column: 1, file: "src/app.tsx", line: 1 }, name: "Dialog", provider: "jsx-fixture", subkind: "jsx",
    };
    const store = new Store([{
      collected: new Set(["site:jsx"]), entities: [site], limits: [], provider: "jsx-fixture", relations: [], universe: ["src/app.tsx"],
    }], provenance);
    const sites = new Query(store).sites({ kind: "jsx" });

    for (const result of [sites.targets().expect(0), sites.targets({ kind: "jsx" }).expect(0)]) {
      expect(result.ok).toBe(false);
      expect(result.limits).toContainEqual(expect.objectContaining({
        kind: "not-collected", provider: "jsx-fixture", detail: expect.stringContaining("relation:jsx"),
      }));
    }
  });

  it("binds direct, object, nested and constructed literals to their own call sites", () => {
    const engine = engineOf({
      "src/events.ts": [
        "declare const bus: { emit(value: string): void };",
        "declare const ws: { send(value: unknown): void };",
        "declare class Packet { constructor(value: string); }",
        "const x = 'interpolation';",
        "bus.emit('ping');",
        "bus.emit(`ready`);",
        "ws.send({ type: 'ping' });",
        "ws.send(JSON.stringify({ type: 'ping' }));",
        "ws.send(`template ${x}`);",
        "new Packet('constructed');",
      ].join("\n"),
    });
    const sites = engine.graph.entities("site");
    const literals = engine.query().sites({ kind: "literal" }).expect(5);
    const observations = sites.filter(({ subkind }) => subkind === "literal").map((literal) => {
      const callId = literal.attrs?.call;
      const call = typeof callId === "string" ? sites.find(({ id }) => id === callId) : undefined;
      return [literal.text, literal.attrs?.callee, call?.subkind, call?.text, literal.attrs?.argument, literal.attrs?.property];
    }).sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));

    expect(literals.ok).toBe(true);
    expect(observations).toEqual([
      ["constructed", "Packet", "construct", "Packet", 0, undefined],
      ["ping", "JSON.stringify", "call", "JSON.stringify", 0, "type"],
      ["ping", "bus.emit", "call", "bus.emit", 0, undefined],
      ["ping", "ws.send", "call", "ws.send", 0, "type"],
      ["ready", "bus.emit", "call", "bus.emit", 0, undefined],
    ].sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))));
    const module = engine.graph.entities("module").find(({ location }) => location.file === "src/events.ts");
    expect(engine.graph.relations(["contains"])).toContainEqual(expect.objectContaining({
      from: module?.id, to: expect.stringContaining("site.literal:src/events.ts"),
    }));
  });

  it("omits literals that a spread, computed key or duplicate property can replace", () => {
    const engine = engineOf({
      "src/events.ts": [
        "declare function send(...values: unknown[]): void;",
        "declare const args: string[], overrides: object, defaults: object, k: string, dyn: string;",
        "send({ type: 'spread-after', ...overrides });",
        "send({ type: 'computed-after', [k]: 'ping' });",
        "send({ type: 'duplicate-after', type: dyn });",
        "send(...args, 'shifted');",
        "send({ type: 'plain' });",
        "send({ ...defaults, type: 'spread-before' });",
      ].join("\n"),
    });
    const values = engine.graph.entities("site").filter(({ subkind }) => subkind === "literal").map(({ text }) => text);

    expect(values.sort()).toEqual(["plain", "spread-before"]);
  });
});
