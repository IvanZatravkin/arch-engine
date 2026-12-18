import { describe, expect, it } from "@jest/globals";

import { snapshotFromFiles } from "../snapshot";
import { openEngine, typescript } from "./open";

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
