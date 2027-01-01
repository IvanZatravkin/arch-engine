import { requireQuerySession, sourceTreeQuery } from "./index";
import { describe, expect, it } from "@jest/globals";
import * as ast from "typescript7/ast";

import { withArchitectureFixture } from "../testing";
import type { ReviewSourceTree } from "./typescript-evidence";

describe("canonical declaration associations", () => {
  it("projects top-level binding patterns once without merging the exported names into one identity", () => {
    withArchitectureFixture({
      "src/index.ts": [
        "export const { a: first, b } = load('data');",
        "const [one, , three] = [1, 2, 3];",
        "function load(source: string) { const { length } = source; return { a: length, b: 2 }; }",
      ].join("\n"),
    }, (context) => {
      const session = requireQuerySession(context);
      const [ordinary] = sourceTreeQuery.collect(context);
      const [review] = sourceTreeQuery.collect({ ...context, includeTypeImportEdges: true, includeEndPositions: true });
      for (const tree of [ordinary, review]) {
        const variables = tree.declarations.filter(({ kind }) => kind === "variable");
        expect(variables.map(({ name, line, column }) => [name, line, column])).toEqual([
          ["{ a: first, b }", 1, 14], ["[one, , three]", 2, 7],
        ]);
        expect(tree.callLiterals?.find(({ value }) => value === "data")?.owner.name).toBe("{ a: first, b }");
        expect(tree.exports.map(({ exportedName }) => exportedName).sort()).toEqual(["b", "first"]);
        expect(tree.exports.every(({ target }) => target === undefined)).toBe(true);
      }
      const source = session.sourceFor("src/index.ts")!;
      const pattern = source.statements.filter(ast.isVariableStatement)[0].declarationList.declarations[0];
      expect(session.declarationAt(pattern)).toBeUndefined();
      expect(session.declarationAt(pattern.name)).toBeUndefined();
    });
  });

  it("retains overload occurrences, real owners, callable/type-only facts and JSX components", () => {
    withArchitectureFixture({
      "src/view.tsx": [
        "export interface Props { label: string; format(): string }",
        "export type Label = string;",
        "export function Widget(props: Props): JSX.Element;",
        "export function Widget(props: Props) { return <div>{props.label}</div>; }",
        "export function Card(): JSX.Element;",
        "export function Card() { return <section />; }",
        "class Panel {",
        "  count = 0;",
        "  run = () => 1;",
        "  constructor() { const seed = 1; void seed; }",
        "  get value() { return 1; }",
        "  set value(next: number) {}",
        "  method(): void {}",
        "}",
        "const view = <Widget label=\"ok\" format={() => \"\"} />;",
      ].join("\n"),
    }, (context) => {
      const session = requireQuerySession(context);
      const source = session.sourceFor("src/view.tsx")!;
      const [tree] = sourceTreeQuery.collect({ ...context, includeTypeImportEdges: true, includeEndPositions: true });
      const declarations = (tree as ReviewSourceTree).typescriptEvidence!.declarations;

      const widgets = declarations.filter(({ ref }) => ref.name === "Widget");
      expect(widgets.map(({ ref }) => ref.start)).toHaveLength(2);
      expect(new Set(widgets.map(({ ref }) => ref.start)).size).toBe(2);
      expect(widgets.every(({ callable, component, owner }) => callable && component && owner === undefined)).toBe(true);

      const cards = declarations.filter(({ ref }) => ref.name === "Card");
      expect(cards).toHaveLength(2);
      expect(cards.every(({ callable, component }) => callable && component)).toBe(true);

      const props = declarations.find(({ ref }) => ref.name === "Props");
      const labelType = declarations.find(({ ref }) => ref.name === "Label");
      const labelProp = declarations.find(({ ref }) => ref.name === "label");
      const formatMethod = declarations.find(({ ref }) => ref.name === "format");
      expect(props?.typeOnly).toBe(true);
      expect(labelType?.typeOnly).toBe(true);
      expect(labelProp?.typeOnly).toBe(true);
      expect(labelProp?.owner?.name).toBe("Props");
      expect(formatMethod?.typeOnly).toBe(true);
      expect(formatMethod?.callable).toBeUndefined();
      expect(formatMethod?.owner?.name).toBe("Props");

      const accessors = declarations.filter(({ ref }) => ref.name === "value");
      expect(accessors).toHaveLength(2);
      expect(accessors.map(({ owner }) => owner?.name)).toEqual(["Panel", "Panel"]);
      expect(declarations.find(({ ref }) => ref.name === "method")?.owner?.name).toBe("Panel");
      expect(declarations.find(({ ref }) => ref.name === "run")?.callable).toBe(true);
      expect(declarations.find(({ ref }) => ref.name === "count")?.callable).toBeUndefined();

      const seed = declarations.find(({ ref }) => ref.name === "seed");
      expect(seed?.owner?.kind).toBe("constructor");
      expect(seed?.owner?.qualifiedName).toBe("Panel.constructor");

      const widget = source.statements.filter(ast.isFunctionDeclaration).find((node) => node.name?.text === "Widget")!;
      expect(session.declarationAt(widget.name)).toEqual(widgets[0]?.ref);
      expect(session.declarationAt(widget)).toEqual(widgets[0]?.ref);
      const parameter = widget.parameters[0]!;
      expect(session.declarationAt(parameter)).toBeUndefined();
      expect(session.declarationAt(source)).toBeUndefined();
      expect(widgets[0]?.owner).toBeUndefined();

      const topLevelView = declarations.find(({ ref }) => ref.name === "view");
      expect(topLevelView?.owner).toBeUndefined();
      expect(topLevelView?.component).toBeUndefined();
    });
  });
});
