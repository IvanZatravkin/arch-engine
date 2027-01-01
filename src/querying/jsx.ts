/** Purpose: Select JSX elements by configured syntax and resolved package origins. */
import * as ast from "typescript7/ast";

import { defineFactKey, isRuntimeModule, requireQuerySession, type FactQuery } from "./index";
import { legacyPosition } from "./legacy-position";
import type { QuerySession } from "./ts7-session";
import { isChecked, selectedSource } from "./ts7-session-syntax";
import {
  comesFromPackageExport,
  identitiesOf,
  primeSymbols,
  type PackageExportSelector,
  type SymbolIdentity,
} from "./ts7-symbols";

interface JsxQueryConfig {
  readonly attributes?: readonly string[];
  readonly id: string;
  readonly intrinsics?: readonly string[];
  readonly origins?: readonly PackageExportSelector[];
}

interface JsxAttributeFact {
  readonly name: string;
  readonly value: string;
}

interface JsxElementFact {
  readonly attributes: readonly JsxAttributeFact[];
  readonly filePath: string;
  readonly intrinsic: string | undefined;
  readonly line: number;
  readonly origins: readonly PackageExportSelector[];
  readonly tag: string;
  readonly target: readonly SymbolIdentity[];
}

const matchesOrigin = (session: QuerySession, node: ast.Node, selector: PackageExportSelector): boolean =>
  comesFromPackageExport(session, node, selector) ||
  (ast.isPropertyAccessExpression(node) && comesFromPackageExport(session, node.expression, selector));

const jsxIntrinsicName = (tag: ast.Node): string | undefined =>
  ast.isIdentifier(tag) && /^[a-z]/u.test(tag.getText()) ? tag.getText() : undefined;

const openingElements = (source: ast.SourceFile): ast.JsxOpeningLikeElement[] => {
  const elements: ast.JsxOpeningLikeElement[] = [];
  const visit = (node: ast.Node): void => {
    if (ast.isJsxOpeningLikeElement(node)) elements.push(node);
    node.forEachChild(visit);
  };
  visit(source);
  return elements;
};

const createJsxQuery = (config: JsxQueryConfig): FactQuery<JsxElementFact> => {
  if (config.id.trim().length === 0) throw new Error("JSX query id must be non-empty.");
  if (
    config.attributes?.some((name) => name.trim().length === 0) === true ||
    config.intrinsics?.some((name) => name.trim().length === 0) === true ||
    config.origins?.some(({ exportName, packageName }) =>
      exportName.trim().length === 0 || packageName.trim().length === 0) === true
  )
    throw new Error("JSX query selectors must be non-empty.");
  const key = defineFactKey<JsxElementFact>(config.id);
  return {
    key,
    collect: (context) => {
      const session = requireQuerySession(context);
      const production = new Set(context.sourceModules
        .filter(({ kind }) => isRuntimeModule(kind)).map(({ filePath }) => filePath));
      return [...production].flatMap((filePath) => {
        if (!/\.[cm]?[jt]sx?$/iu.test(filePath)) return [];
        const source = selectedSource(session, filePath);
        const elements = openingElements(source);
        if (elements.length === 0) return [];
        const checked = isChecked(session, source);
        if (checked) primeSymbols(session, elements.map(({ tagName }) => tagName));
        return elements.flatMap((element) => {
          const tag = element.tagName;
          const tagName = tag.getText();
          const intrinsic = jsxIntrinsicName(tag);
          const origins = checked ? (config.origins ?? []).filter((selector) =>
            matchesOrigin(session, tag, selector)) : [];
          const selected =
            (config.intrinsics?.includes(intrinsic ?? "") ?? false) ||
            origins.length > 0 ||
            (config.intrinsics === undefined && config.origins === undefined);
          if (!selected) return [];
          return [{
            attributes: element.attributes.properties.flatMap((attribute) => {
              if (!ast.isJsxAttribute(attribute)) return [];
              const name = attribute.name.getText();
              return config.attributes?.includes(name) === false
                ? []
                : [{ name, value: attribute.initializer?.getText() ?? "" }];
            }),
            filePath,
            intrinsic,
            line: legacyPosition(element).line,
            origins,
            tag: tagName,
            target: checked ? identitiesOf(session, tag, context.rootDirectory) : [],
          }];
        });
      });
    },
  };
};

export { createJsxQuery, jsxIntrinsicName };
export type { JsxAttributeFact, JsxElementFact, JsxQueryConfig };
