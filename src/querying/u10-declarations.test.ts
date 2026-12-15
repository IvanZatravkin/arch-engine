import { describe, expect, it } from "@jest/globals";
import { SyntaxKind } from "ts-morph";

import { withArchitectureFixture } from "../testing";
import { collectDeclarationAssociations } from "./declaration-evidence";
import { declarationOwnerOf } from "./source-module-ast";

describe("canonical declaration associations", () => {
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
    }, ({ project, rootDirectory }) => {
      const source = project.getSourceFile(`${rootDirectory}/src/view.tsx`)!;
      const associations = collectDeclarationAssociations([source], rootDirectory);
      const declarations = associations.declarations;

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

      const widget = source.getDescendantsOfKind(SyntaxKind.FunctionDeclaration).find((node) => node.getName() === "Widget")!;
      expect(associations.declarationAt(widget.getNameNode())).toEqual(widgets[0]?.ref);
      expect(associations.declarationAt(widget.compilerNode)).toEqual(widgets[0]?.ref);
      const parameter = widget.getParameters()[0]!;
      expect(associations.declarationAt(parameter)).toBeUndefined();
      expect(associations.declarationAt(source)).toBeUndefined();
      expect(declarationOwnerOf(widget)).toBeUndefined();

      const topLevelView = declarations.find(({ ref }) => ref.name === "view");
      expect(topLevelView?.owner).toBeUndefined();
      expect(topLevelView?.component).toBeUndefined();
    });
  });
});
