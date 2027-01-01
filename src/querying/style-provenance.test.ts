import { describe, expect, it } from "@jest/globals";

import { openEngine, typescript } from "../engine";
import { withArchitectureFixture } from "../testing";

import { createStyleQuery, styleProvenanceExtension } from "./style-query";

describe("generic style provenance", () => {
  it("follows static computed keys through the same nested properties and producers as plain keys", () => {
    withArchitectureFixture({
      "src/card.tsx": [
        "import * as ui from 'ui';",
        "const key = 'theme'; const a = b; const b = a;",
        "const palette = { theme: { color: 'red' }, [key]: { color: 'red' } };",
        "export const Card = ui.styled.div(palette);",
        "export const Cycle = ui.styled.div({ [a]: 'unknown', color: b });",
      ].join("\n"),
    }, (context) => {
      const [owner, cycle] = createStyleQuery({
        factories: [{ exportName: "styled", packageName: "ui" }], id: "computed-theme",
      }).collect(context);
      expect(owner.properties.map(({ name }) => name)).toEqual(["theme", "color", "theme", "color"]);
      const [, plain, , computed] = owner.properties;
      expect(plain).toMatchObject({
        literalValue: "red", producers: ["src/card.tsx#palette"], valueSignature: "StringLiteral:\"red\"",
        producerTargets: [{ filePath: "src/card.tsx", line: 3, column: 7 }],
        producerOccurrences: [{ filePath: "src/card.tsx", line: 4, column: 35 }],
      });
      expect(plain.declarationScope).toBe("src/card.tsx:3:26");
      expect(plain.origin).toEqual({ filePath: "src/card.tsx", line: 3, column: 28, endLine: 3, endColumn: 40 });
      expect(computed).toEqual({
        ...plain, declarationScope: "src/card.tsx:3:51", origin: { ...plain.origin, column: 53, endColumn: 65 },
      });
      expect(owner.unknownValues).toEqual([]);
      expect(cycle.unresolved).toEqual(["[a]: 'unknown'"]);
      expect(cycle.unknownValues).toHaveLength(1);
      expect(cycle.properties).toMatchObject([{ name: "color", literalValue: undefined }]);
    });
  });

  it("carries destructured inputs through template helpers and unwraps only configured JSX calls", () => {
    withArchitectureFixture({
      "src/style.tsx": [
        "import styled, { css } from 'ui';",
        "const make = (ink: string) => ({ color: ink });",
        "export const Card = styled.div`${({ tone: t }) => make(t)}`;",
        "export const view = <Card css={css({ margin: -2 })} raw={{ padding: 1 }} skip={{ ignored: 2 }} />;",
      ].join("\n"),
      "src/view.jsx": "export const view = <div raw={{ color: 'gold' }} />;",
    }, (context) => {
      const helper = { exportName: "css", packageName: "ui" };
      const facts = createStyleQuery({
        factories: [{ exportName: "default", packageName: "ui" }], id: "template-inputs",
        jsxAttributes: [{ name: "css", helper }, { name: "raw", helper, helperMode: "unwrap" }, { name: "skip", helper }],
      }).collect(context);
      expect(facts.map(({ symbol }) => symbol)).toEqual(["Card", "Card.css", "Card.raw", "div.raw"]);
      expect(facts[0].properties).toMatchObject([{ name: "color", inputs: ["tone"], producers: ["src/style.tsx#make"] }]);
      expect(facts.slice(1).map((fact) => fact.properties.map(({ literalValue }) => literalValue))).toEqual([[-2], [1], ["gold"]]);
      expect(facts[3].target).toEqual([]);
    }, { compilerOptions: { allowJs: false } });
  });

  it("records exact property scope and a scalar reached through a const alias", () => {
    withArchitectureFixture({
      "src/card.tsx": [
        "import styled from '@emotion/styled';",
        "const tone = 'red' as const;",
        "export const Card = styled.div({ color: tone });",
      ].join("\n"),
    }, (context) => {
      const [owner] = createStyleQuery({
        factories: [{ exportName: "default", packageName: "@emotion/styled" }],
        id: "style-provenance-test",
      }).collect(context);
      expect(owner.properties).toEqual([
        expect.objectContaining({
          declarationScope: expect.stringContaining("src/card.tsx:"),
          literalValue: "red",
          name: "color",
          origin: expect.objectContaining({ filePath: "src/card.tsx", line: 3 }),
        }),
      ]);
    });
  });

  it("keeps repeated selector paths distinct and connects each property to its captured producer", () => {
    withArchitectureFixture({
      "src/card.tsx": [
        "import styled from '@emotion/styled';",
        "const shared = { color: null };",
        "export const Card = styled.div({ hover: shared, active: shared });",
      ].join("\n"),
    }, (context) => {
      const extension = styleProvenanceExtension({
        factories: [{ exportName: "default", packageName: "@emotion/styled" }],
        id: "style-provenance-relations-test",
        isSelector: (name) => name === "hover" || name === "active",
      });
      const engine = openEngine(context.files, { providers: [typescript({ extensions: [extension], tsconfig: "tsconfig.json" })], cache: false });
      const properties = engine.query().extensions({ kind: "style-definition" }).sites({ kind: "style-property" })
        .where({ attrs: { literalValue: "null" } }).all();
      expect(properties.items.map(({ attrs }) => attrs?.selectors).sort()).toEqual(["active", "hover"]);
      expect(properties.items.map(({ id }) => id).sort()).toHaveLength(2);
      expect(properties.items.every(({ attrs }) => attrs?.literalType === "null")).toBe(true);
      const origins = engine.query().extensions({ kind: "style-definition" }).sites({ kind: "style-property" })
        .where({ attrs: { selectors: "hover" } }).targets({ kind: "style-origin" }).all();
      expect(origins.items.map(({ name }) => name)).toEqual(["shared"]);
      expect(engine.graph.relations(["style-origin"])).toHaveLength(2);
    });
  });

  it("attaches style owners to their real module and preserves scalar types and signs", () => {
    withArchitectureFixture({
      "src/card.tsx": [
        "import styled from '@emotion/styled';",
        "export const Card = styled.div({ zIndex: 0, opacity: -1, enabled: false });",
      ].join("\n"),
    }, (context) => {
      const extension = styleProvenanceExtension({
        factories: [{ exportName: "default", packageName: "@emotion/styled" }],
        id: "style-module-scope-test",
      });
      const engine = openEngine(context.files, { providers: [typescript({ extensions: [extension], tsconfig: "tsconfig.json" })], cache: false });
      const moduleStyles = engine.query().files("src/card.tsx").extensions({ kind: "style-definition" }).all();
      expect(moduleStyles.items.map(({ name }) => name)).toEqual(["Card"]);
      const properties = engine.query().files("src/card.tsx").extensions({ kind: "style-definition" })
        .sites({ kind: "style-property" }).all();
      expect(properties.items.map(({ attrs }) => [attrs?.name, attrs?.literalValue, attrs?.literalType])).toEqual([
        ["zIndex", 0, "number"], ["opacity", -1, "number"], ["enabled", false, "boolean"],
      ]);
    });
  });

  it("keeps unknown dynamic values visible without leaking their limits into a clean module", () => {
    withArchitectureFixture({
      "src/card.tsx": [
        "import styled from '@emotion/styled';",
        "const color = () => getColor();",
        "export const Card = styled.div({ color: color() });",
        "export const SameFileClean = styled.div({ color: 'blue' });",
      ].join("\n"),
      "src/clean.tsx": [
        "import styled from '@emotion/styled';",
        "export const Clean = styled.div({ color: 'red' });",
      ].join("\n"),
    }, (context) => {
      const extension = styleProvenanceExtension({
        factories: [{ exportName: "default", packageName: "@emotion/styled" }],
        id: "style-limit-scope-test",
      });
      const engine = openEngine(context.files, { providers: [typescript({ extensions: [extension], tsconfig: "tsconfig.json" })], cache: false });
      const clean = engine.query().files("src/clean.tsx").extensions({ kind: "style-definition" })
        .sites({ kind: "style-property" }).all();
      expect(clean.items.map(({ attrs }) => attrs?.literalValue)).toEqual(["red"]);
      expect(clean.limits.some(({ kind }) => kind === "not-collected")).toBe(false);
      const sameFileClean = engine.query().files("src/card.tsx").extensions({ kind: "style-definition", name: "SameFileClean" })
        .sites({ kind: "style-property" }).all();
      expect(sameFileClean.items.map(({ attrs }) => attrs?.literalValue)).toEqual(["blue"]);
      expect(sameFileClean.limits.some(({ kind }) => kind === "not-collected")).toBe(false);
      const dynamic = engine.query().files("src/card.tsx").extensions({ kind: "style-definition" })
        .sites({ kind: "style-property" }).where({ attrs: { literalValue: "red" } }).expect(0);
      expect(dynamic.ok).toBe(false);
      expect(dynamic.limits.some(({ kind }) => kind === "not-collected")).toBe(true);
      const authoredSite = engine.query().files("src/card.tsx").extensions({ kind: "style-definition", name: "Card" })
        .sites({ kind: "style-property" }).expect(1);
      expect(authoredSite.ok).toBe(true);
      expect(authoredSite.limits.some(({ kind }) => kind === "not-collected")).toBe(false);
    });
  });

  it("separates selector and authored-site coverage from unresolved origins and literal values", () => {
    withArchitectureFixture({
      "src/card.tsx": [
        "import styled from '@emotion/styled';",
        "const color = 'crimson' as const;",
        "const hover = () => ({ color: 'red' });",
        "declare const missing: Record<string, unknown>;",
        "declare function externalStyle(): Record<string, unknown>;",
        "export const Card = styled.div({ color, hover: hover(), active: true ? { background: 'blue' } : { background: 'black' }, ...missing, ...externalStyle() });",
        "export const Selectors = styled.div({ hover: hover(), active: true ? { background: 'blue' } : { background: 'black' } });",
      ].join("\n"),
    }, (context) => {
      const extension = styleProvenanceExtension({
        factories: [{ exportName: "default", packageName: "@emotion/styled" }],
        id: "style-value-origin-scope-test",
        isSelector: (name) => name === "hover" || name === "active",
      });
      const engine = openEngine(context.files, { providers: [typescript({ extensions: [extension], tsconfig: "tsconfig.json" })], cache: false });
      const owner = engine.query().files("src/card.tsx").extensions({ kind: "style-definition", name: "Card" }).all();
      expect(owner.items).toHaveLength(1);
      const properties = engine.query().files("src/card.tsx").extensions({ kind: "style-definition", name: "Card" })
        .sites({ kind: "style-property" }).all();
      expect(properties.items.map(({ attrs }) => [attrs?.name, attrs?.literalValue])).toContainEqual(["color", "crimson"]);
      expect(properties.items.map(({ attrs }) => attrs?.name).sort()).toEqual(["background", "background", "color", "color"]);
      expect(properties.limits.some(({ kind, detail }) => kind === "not-collected" && detail.includes("unresolved producers"))).toBe(true);
      const selectorProperties = engine.query().files("src/card.tsx").extensions({ kind: "style-definition", name: "Selectors" })
        .sites({ kind: "style-property" }).all();
      expect(selectorProperties.items.map(({ attrs }) => attrs?.name).sort()).toEqual(["background", "background", "color"]);
      expect(selectorProperties.limits.some(({ kind }) => kind === "not-collected")).toBe(false);
    });
  });

  it("keeps an out-of-scope origin limit on origin traversal only", () => {
    withArchitectureFixture({
      "src/card.tsx": [
        "import styled from '@emotion/styled';",
        "import { palette } from '../vendor/tokens';",
        "export const Card = styled.div(palette);",
      ].join("\n"),
      "vendor/tokens.ts": "export const palette = { color: 'navy' };",
    }, (context) => {
      const extension = styleProvenanceExtension({
        factories: [{ exportName: "default", packageName: "@emotion/styled" }],
        id: "style-origin-scope-test",
      });
      const engine = openEngine(context.files, { providers: [typescript({ extensions: [extension], globs: ["src/**/*.tsx"], tsconfig: "tsconfig.json" })], cache: false });
      const site = engine.query().files("src/card.tsx").extensions({ kind: "style-definition", name: "Card" })
        .sites({ kind: "style-property" }).expect(1);
      expect(site.ok).toBe(true);
      expect(site.limits.some(({ kind }) => kind === "not-collected")).toBe(false);
      const origin = engine.query().files("src/card.tsx").extensions({ kind: "style-definition", name: "Card" })
        .sites({ kind: "style-property" }).targets({ kind: "style-origin" }).expect(0);
      expect(origin.ok).toBe(false);
      expect(origin.limits.some(({ kind }) => kind === "not-collected")).toBe(true);
    });
  });

  it("retains distinct identity when one style property is reached through two call sites", () => {
    withArchitectureFixture({
      "src/card.tsx": [
        "import styled from '@emotion/styled';",
        "const make = (color: string) => ({ color });",
        "export const Card = styled.div([make('red'), make('blue')]);",
      ].join("\n"),
    }, (context) => {
      const extension = styleProvenanceExtension({
        factories: [{ exportName: "default", packageName: "@emotion/styled" }],
        id: "style-call-identity-test",
      });
      const engine = openEngine(context.files, { providers: [typescript({ extensions: [extension], tsconfig: "tsconfig.json" })], cache: false });
      const properties = engine.query().files("src/card.tsx").extensions({ kind: "style-definition" })
        .sites({ kind: "style-property" }).all();
      expect(properties.items.map(({ attrs }) => attrs?.name)).toEqual(["color", "color"]);
      expect(new Set(properties.items.map(({ id }) => id)).size).toBe(2);
    });
  });

  it("resolves shorthand properties back to their style parameter", () => {
    withArchitectureFixture({
      "src/card.tsx": [
        "import styled from '@emotion/styled';",
        "import { importedBorder } from './tokens';",
        "const color = 'crimson' as const;",
        "let mutableColor = 'red';",
        "mutableColor = 'blue';",
        "export const ImportedCard = styled.div({ importedBorder });",
        "export const ConstCard = styled.div({ color });",
        "export const ParamCard = styled.div(({ color }) => ({ color }));",
        "export const MutableShorthandCard = styled.div({ mutableColor });",
        "export const MutableExplicitCard = styled.div({ mutableColor: mutableColor });",
      ].join("\n"),
      "src/tokens.ts": "export const importedBorder = 'gold' as const;",
    }, (context) => {
      const cards = createStyleQuery({
        factories: [{ exportName: "default", packageName: "@emotion/styled" }],
        id: "style-parameter-shorthand-test",
      }).collect(context);
      const constCard = cards.find(({ symbol }) => symbol === "ConstCard");
      expect(constCard?.properties).toEqual([
        expect.objectContaining({ name: "color", literalValue: "crimson" }),
      ]);
      expect(cards.find(({ symbol }) => symbol === "ImportedCard")?.properties).toEqual([
        expect.objectContaining({ name: "importedBorder", literalValue: "gold" }),
      ]);
      const paramCard = cards.find(({ symbol }) => symbol === "ParamCard");
      expect(paramCard?.properties).toEqual([
        expect.objectContaining({
          inputs: ["color"],
          literalValue: undefined,
          name: "color",
          valueSignature: "parameter:0",
        }),
      ]);
      expect(paramCard?.unknownValues).toHaveLength(1);
      const mutableShorthand = cards.find(({ symbol }) => symbol === "MutableShorthandCard");
      const mutableExplicit = cards.find(({ symbol }) => symbol === "MutableExplicitCard");
      expect(mutableShorthand?.properties[0]?.literalValue).toBeUndefined();
      expect(mutableShorthand?.unknownValues).toHaveLength(1);
      expect(mutableShorthand?.properties[0]?.valueSignature).toBe(mutableExplicit?.properties[0]?.valueSignature);
      expect(mutableExplicit?.properties[0]?.literalValue).toBeUndefined();
      expect(mutableExplicit?.unknownValues).toHaveLength(1);
    });
  });
});
