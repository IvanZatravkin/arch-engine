/** Purpose: Check JSX selection and declaration identity against captured, session-owned syntax. */
import { describe, expect, it } from "@jest/globals";
import * as ast from "typescript7/ast";

import { withArchitectureFixture } from "../testing";
import { requireQuerySession } from "./index";
import { createJsxQuery, jsxIntrinsicName } from "./jsx";
import { legacyPosition } from "./legacy-position";
import { identitiesOf } from "./ts7-symbols";

const filePath = "src/view.tsx";
const button = { packageName: "@/ui", exportName: "Button" };
const absent = { packageName: "missing", exportName: "default" };
const origins = [button, absent, button];
const selected = createJsxQuery({ id: "selected", origins, attributes: ["title", "active"] });
const all = createJsxQuery({ id: "all" });

describe("JSX facts", () => {
  it("keeps import provenance separate from resolved targets, including aliases and shadowing", () => {
    const files = {
      "src/ui.ts": "export function Button(): null; export function Button() { return null; }",
      "src/view.test.tsx": "const ignored = <aside/>;",
      "src/view.stories.tsx": "const ignored = <article/>;",
      [filePath]: [
        "import { Button, Button as Renamed } from '@/ui';",
        "import * as UI from '@/ui';",
        "import Box from 'missing';",
        "const page = <main><Button /><Renamed active {...props} skip title=\"A &amp; B\">",
        "<UI.Button title={text}/><Box/><Box.Part/><Unbound/>",
        "</Renamed></main>;",
        "function local() { const Renamed = () => null; return <Renamed/>; }",
      ].join("\r\n"),
    };
    withArchitectureFixture(files, (context) => {
      const target = { file: "src/ui.ts", symbol: "Button" };
      const base = { filePath, intrinsic: undefined, line: 4, attributes: [], origins: [button, button], target: [target, target] };
      expect(selected.collect(context)).toStrictEqual([
        { ...base, tag: "Button" },
        { ...base, tag: "Renamed", attributes: [{ name: "active", value: "" }, { name: "title", value: "\"A &amp; B\"" }] },
        { ...base, tag: "UI.Button", line: 5, attributes: [{ name: "title", value: "{text}" }] },
        { ...base, tag: "Box", line: 5, origins: [absent], target: [] },
        { ...base, tag: "Box.Part", line: 5, origins: [absent], target: [] },
      ]);
      const rows = all.collect(context);
      expect(rows.map(({ tag }) => tag)).toEqual(["main", "Button", "Renamed", "UI.Button", "Box", "Box.Part", "Unbound", "Renamed"]);
      expect(rows.at(-2)).toStrictEqual({ ...base, tag: "Unbound", line: 5, origins: [], target: [] });
      expect(rows.at(-1)).toStrictEqual({
        ...base, tag: "Renamed", line: 7, origins: [], target: [{ file: filePath, symbol: "Renamed" }],
      });
      expect(createJsxQuery({ id: "none", origins: [] }).collect(context)).toEqual([]);
      expect(createJsxQuery({ id: "none", intrinsics: [] }).collect(context)).toEqual([]);
    });
  });

  it("uses the same intrinsic names for style facts and rejects a previous session's binding", () => {
    const files = { [filePath]: "const View = () => null; const page = <>\r\n<View/>\r😀\u2028\u2029<small/><UI.Card/></>;" };
    const previous = withArchitectureFixture(files, (context) => {
      const tags: ast.JsxTagNameExpression[] = [];
      const visit = (node: ast.Node): void => {
        if (ast.isJsxOpeningLikeElement(node)) tags.push(node.tagName);
        node.forEachChild(visit);
      };
      visit(requireQuerySession(context).sourceFor(filePath)!);
      expect(tags.map(jsxIntrinsicName)).toEqual([undefined, "small", undefined]);
      expect(legacyPosition(tags[1])).toEqual({ line: 2, column: 6 });
      expect(createJsxQuery({ id: "small", intrinsics: ["small"] }).collect(context)).toStrictEqual([
        { tag: "small", intrinsic: "small", line: 2, filePath, origins: [], attributes: [], target: [] },
      ]);
      expect(all.collect(context)[0].target).toEqual([{ file: filePath, symbol: "View" }]);
      return tags[0];
    });
    withArchitectureFixture(files, (context) => {
      expect(() => identitiesOf(requireQuerySession(context), previous, context.rootDirectory))
        .toThrow("different query session");
      expect(all.collect(context)[0].target).toEqual([{ file: filePath, symbol: "View" }]);
    });
  });

  it("keeps syntax for generated JSX excluded from the checker without claiming an import", () => {
    const filePath = "src/generated/view.jsx";
    withArchitectureFixture({
      "src/ui.ts": "export function Button() { return null; }",
      [filePath]: "import { Button } from '@/ui'; const page = <Button active/>;",
    }, (context) => {
      expect(requireQuerySession(context).sourceFor(filePath)).toBeUndefined();
      expect(all.collect(context)).toStrictEqual([{
        tag: "Button", intrinsic: undefined, line: 1, filePath, origins: [], target: [],
        attributes: [{ name: "active", value: "" }],
      }]);
      expect(selected.collect(context)).toEqual([]);
    }, { compilerOptions: { allowJs: false } });
  });
});
