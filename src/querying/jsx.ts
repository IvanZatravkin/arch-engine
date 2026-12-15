/** Purpose: Select JSX elements by configured syntax and resolved package origins. */
import { Node as MorphNode, SyntaxKind } from "ts-morph";

import {
  comesFromPackageExport,
  identitiesOf,
  projectPath,
  type PackageExportSelector,
  type SymbolIdentity,
} from "./symbols";

import { defineFactKey, isRuntimeModule, requireQueryProject, type FactQuery } from "./index";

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

const matchesOrigin = (node: MorphNode, selector: PackageExportSelector): boolean =>
  comesFromPackageExport(node, selector) ||
  (MorphNode.isPropertyAccessExpression(node) &&
    comesFromPackageExport(node.getExpression(), selector));

const jsxIntrinsicName = (tag: MorphNode): string | undefined =>
  MorphNode.isIdentifier(tag) && /^[a-z]/u.test(tag.getText()) ? tag.getText() : undefined;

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
      const production = new Set(context.sourceModules
        .filter(({ kind }) => isRuntimeModule(kind)).map(({ filePath }) => filePath));
      return requireQueryProject(context).getSourceFiles().flatMap((source) => {
        const filePath = projectPath(source, context.rootDirectory);
        if (!production.has(filePath)) return [];
        const elements = [
          ...source.getDescendantsOfKind(SyntaxKind.JsxOpeningElement),
          ...source.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement),
        ].sort((left, right) => left.getStart() - right.getStart());
        return elements.flatMap((element) => {
          const tag = element.getTagNameNode();
          const tagName = tag.getText();
          const intrinsic = jsxIntrinsicName(tag);
          const origins = (config.origins ?? []).filter((selector) =>
            matchesOrigin(tag, selector));
          const selected =
            (config.intrinsics?.includes(intrinsic ?? "") ?? false) ||
            origins.length > 0 ||
            (config.intrinsics === undefined && config.origins === undefined);
          if (!selected) return [];
          return [{
            attributes: element.getAttributes().flatMap((attribute) => {
              if (!MorphNode.isJsxAttribute(attribute)) return [];
              const name = attribute.getNameNode().getText();
              return config.attributes?.includes(name) === false
                ? []
                : [{ name, value: attribute.getInitializer()?.getText() ?? "" }];
            }),
            filePath,
            intrinsic,
            line: element.getStartLineNumber(),
            origins,
            tag: tagName,
            target: identitiesOf(tag, context.rootDirectory),
          }];
        });
      });
    },
  };
};

export { createJsxQuery, jsxIntrinsicName };
export type { JsxAttributeFact, JsxElementFact, JsxQueryConfig };
