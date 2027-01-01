/** Purpose: Verify TS7 value-flow tracking, shorthand parity, scoping, and partial-handle refusal. */
import { describe, expect, it } from "@jest/globals";
import * as ast from "typescript7/ast";

import { withArchitectureFixture } from "../testing";
import { requireQuerySession } from "./index";
import { createValueFlowQuery } from "./value-flow";
import { collectSourceNodes, createValueBindings } from "./value-flow-bindings";

const themeOrigin = { packageName: "@/state", exportName: "useTheme" };
const pairOrigin = { packageName: "@/state", exportName: "usePair" };

const stateSource = [
  "export function usePair(): [string, string, ...string[]] { return [\"\", \"\"]; }",
  "export function useTheme(): { color: string } { return { color: \"\" }; }",
].join("\n");

describe("value flow query", () => {
  it("reports identical direct, spread, and style consumptions for shorthand and explicit properties", () => {
    const query = createValueFlowQuery({
      id: "shorthand-parity",
      calls: [{ members: ["color"], origin: themeOrigin }],
      styleAttributes: ["style"],
    });
    const files = {
      "src/state.ts": stateSource,
      "src/view.tsx": [
        "import { useTheme } from \"@/state\";",
        "function Box(_props: Record<string, unknown>) { return null; }",
        "export function Shorthand() {",
        "  const { color } = useTheme();",
        "  const props = { color };",
        "  return <Box props={props} {...props} style={{ color }} />;",
        "}",
        "export function Explicit() {",
        "  const { color } = useTheme();",
        "  const props = { color: color };",
        "  return <Box props={props} {...props} style={{ color: color }} />;",
        "}",
      ].join("\n"),
    };
    withArchitectureFixture(files, (context) => {
      const rows = query.collect(context);
      expect(rows).toHaveLength(2);
      const normalize = (row: (typeof rows)[number]) => row.consumptions.map((item) => ({
        ...item,
        line: item.line - row.call.line,
      }));
      const target = [{ file: "src/view.tsx", symbol: "Box" }];
      expect(normalize(rows[0]!)).toStrictEqual([
        { filePath: "src/view.tsx", kind: "object-property", line: 1, name: "color", target: [] },
        { filePath: "src/view.tsx", kind: "object-property", line: 2, name: "color", target: [] },
        { filePath: "src/view.tsx", kind: "jsx-attribute", line: 2, name: "props", target },
        { filePath: "src/view.tsx", kind: "jsx-attribute", line: 2, name: "color", target },
        { filePath: "src/view.tsx", kind: "jsx-attribute", line: 2, name: "style", target },
        { filePath: "src/view.tsx", kind: "style-property", line: 2, name: "color", target },
      ]);
      expect(normalize(rows[0]!)).toStrictEqual(normalize(rows[1]!));
    });
  });

  it("handles reverse aliases, cycles, shadowing, wrappers, tuple limits, spreads, and duplicate selectors", () => {
    const query = createValueFlowQuery({
      id: "edge-cases",
      calls: [
        { members: ["0", "2"], origin: pairOrigin },
        { members: ["0", "2"], origin: pairOrigin },
      ],
    });
    const files = {
      "src/state.ts": stateSource,
      "src/flow.tsx": [
        "import { usePair } from \"@/state\";",
        "function Box(_props: Record<string, unknown>) { return null; }",
        "export function Panel() {",
        "  const later = value;",
        "  const [value, , third, ...rest] = usePair();",
        "  const wrapped = ((usePair() as unknown) satisfies [string, string, ...string[]]);",
        "  const [nested] = wrapped;",
        "  const [[deep]] = usePair() as unknown as [[string]];",
        "  const loopA: string = loopB;",
        "  const loopB: string = loopA;",
        "  const cycX: Record<string, unknown> = { ...cycY };",
        "  const cycY: Record<string, unknown> = { ...cycX };",
        "  const unused = usePair();",
        "  { const value = \"local\"; const shadowed = { value, \"quoted-key\": rest, 'single': deep }; }",
        "  const spread = { ...{ \"data-val\": later, third } };",
        "  return <Box data-a={nested} {...spread} {...cycX}><Box data-b={later} /></Box>;",
        "}",
      ].join("\n"),
    };
    withArchitectureFixture(files, (context) => {
      const target = [{ file: "src/flow.tsx", symbol: "Box" }];
      const summary = query.collect(context).map(({ call, member, consumptions }) => [
        call.line,
        member,
        consumptions.map(({ kind, line, name, target: targets }) => [kind, line, name, targets]),
      ]);
      expect(summary).toStrictEqual([
        [5, "0", [
          ["object-property", 15, "data-val", []],
          ["jsx-attribute", 16, "data-val", target],
          ["jsx-attribute", 16, "data-b", target],
        ]],
        [5, "2", [["object-property", 15, "third", []], ["jsx-attribute", 16, "third", target]]],
        [5, "0", [
          ["object-property", 15, "data-val", []],
          ["jsx-attribute", 16, "data-val", target],
          ["jsx-attribute", 16, "data-b", target],
        ]],
        [5, "2", [["object-property", 15, "third", []], ["jsx-attribute", 16, "third", target]]],
        [6, "0", [["jsx-attribute", 16, "data-a", target]]],
        [6, "2", []],
        [6, "0", [["jsx-attribute", 16, "data-a", target]]],
        [6, "2", []],
        [8, "0", []],
        [8, "2", []],
        [8, "0", []],
        [8, "2", []],
        [13, "0", []],
        [13, "2", []],
        [13, "0", []],
        [13, "2", []],
      ]);
    });
  });

  it("tracks renamed and property uses with contained paths, includes generated calls, and skips non-runtime or unchecked files", () => {
    const query = createValueFlowQuery({
      id: "runtime-and-deps",
      calls: [{ members: ["color"], origin: themeOrigin }],
    });
    const files = {
      "src/state.ts": stateSource,
      "node_modules/ui-pkg/package.json": JSON.stringify({ types: "index.d.ts" }),
      "node_modules/ui-pkg/index.d.ts": "export declare function Widget(props: Record<string, unknown>): null;",
      "src/view.tsx": [
        "import { useTheme } from \"@/state\";",
        "import { Widget } from \"ui-pkg\";",
        "export function View() {",
        "  const theme = useTheme();",
        "  const { color: renamed } = theme;",
        "  return <Widget a={renamed} b={theme.color} />;",
        "}",
      ].join("\n"),
      "src/view.test.tsx": "import { useTheme } from \"@/state\"; const x = useTheme();",
      "src/view.stories.tsx": "import { useTheme } from \"@/state\"; const x = useTheme();",
      "src/generated/view.tsx": "import { useTheme } from \"@/state\"; const x = useTheme();",
      "src/runtime.jsx": "import { useTheme } from \"@/state\"; const x = useTheme();",
    };
    withArchitectureFixture(files, (context) => {
      const target = [{ file: "node_modules/ui-pkg/index.d.ts", symbol: "Widget" }];
      const rows = query.collect(context);
      expect(context.sourceModules.find(({ filePath }) => filePath === "src/generated/view.tsx")?.kind).toBe("generated");
      expect(rows).toStrictEqual([{
        call: { filePath: "src/generated/view.tsx", line: 1 },
        member: "color",
        origin: themeOrigin,
        consumptions: [],
      }, {
        call: { filePath: "src/view.tsx", line: 4 },
        member: "color",
        origin: themeOrigin,
        consumptions: [
          { filePath: "src/view.tsx", kind: "jsx-attribute", line: 6, name: "a", target },
          { filePath: "src/view.tsx", kind: "jsx-attribute", line: 6, name: "b", target },
        ],
      }]);
      expect(rows[1]!.consumptions[0]!.target[0]!.file).not.toContain(context.rootDirectory);
    }, { compilerOptions: { allowJs: false } });
  });

  it("refuses shorthand bindings when declaration handles are incomplete", () => {
    const files = {
      "src/state.ts": stateSource,
      "src/view.tsx": "import { useTheme } from \"@/state\"; const { color } = useTheme(); const props = { color };",
    };
    withArchitectureFixture(files, (context) => {
      const session = requireQuerySession(context);
      const source = session.sourceFor("src/view.tsx")!;
      const { identifiers, shorthands } = collectSourceNodes(source);
      const shorthand = shorthands[0]!;
      if (!ast.isIdentifier(shorthand.name)) throw new Error("Expected identifier shorthand name.");
      const shorthandName = shorthand.name;
      const missingDeclaration = {
        ...session,
        symbolDeclarations: (symbols: Parameters<typeof session.symbolDeclarations>[0]) =>
          session.symbolDeclarations(symbols).map((nodes) => [...nodes, undefined]),
      };
      const missingValue = {
        ...session,
        valueDeclarations: (symbols: Parameters<typeof session.valueDeclarations>[0]) =>
          symbols.map(() => undefined),
      };
      expect(createValueBindings(missingDeclaration, source, identifiers, shorthands).declarations.get(shorthandName))
        .toStrictEqual([]);
      expect(createValueBindings(missingValue, source, identifiers, shorthands).declarations.get(shorthandName))
        .toStrictEqual([]);
      expect(createValueBindings(session, source, identifiers, shorthands).declarations.get(shorthandName)?.length)
        .toBe(1);
    });
  });
});
