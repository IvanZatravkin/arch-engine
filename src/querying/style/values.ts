/** Purpose: Collect style definitions selected by consumer-supplied framework syntax. */
import {
  Node as MorphNode,
  SyntaxKind,
  type Expression,
  type Project,
  type SourceFile,
} from "ts-morph";

import { jsxIntrinsicName } from "../jsx";
import {
  comesFromPackageExport,
  identitiesOf,
  type PackageExportSelector,
  type SymbolIdentity,
} from "../symbols";

import { collectStyleValues } from "./value-walker";

import type { StylePropertyOrigin, StyleScalar, StyleSelectorPredicate } from "./property-metadata";

interface StyleAttributeSelector {
  readonly name: string;
  readonly helper?: PackageExportSelector;
  readonly helperMode?: "only" | "unwrap";
}

interface StyleQueryConfig {
  readonly factories: readonly PackageExportSelector[];
  readonly id: string;
  readonly isSelector?: StyleSelectorPredicate;
  readonly jsxAttributes?: readonly StyleAttributeSelector[];
}

interface StylePropertyFact {
  readonly declarationScope: string;
  readonly inputs: readonly string[];
  readonly line: number;
  readonly literals: readonly string[];
  readonly literalValue: StyleScalar | undefined;
  readonly name: string;
  readonly origin: StylePropertyOrigin;
  readonly producers: readonly string[];
  readonly producerTargets: readonly StylePropertyOrigin[];
  readonly producerOccurrences: readonly StylePropertyOrigin[];
  readonly selectors: readonly string[];
  readonly value: string;
  readonly valueSignature: string;
}

const stylePropertySignature = ({
  name,
  selectors,
  valueSignature,
}: StylePropertyFact): string => `${selectors.join("/")}:${name}=${valueSignature}`;

const styleCapabilitySignature = (
  properties: readonly StylePropertyFact[],
): readonly string[] => [...new Set(properties.map(stylePropertySignature))].sort();

interface StyleValueFacts {
  calls: Set<string>;
  readonly isSelector: StyleSelectorPredicate | undefined;
  properties: StylePropertyFact[];
  unresolved: Set<string>;
  unknownValues: StylePropertyOrigin[];
}

interface StyleDefinitionFact {
  readonly calls: readonly string[];
  readonly column: number;
  readonly endColumn: number;
  readonly endLine: number;
  readonly filePath: string;
  readonly id: string;
  readonly intrinsic: string | undefined;
  readonly line: number;
  readonly properties: readonly StylePropertyFact[];
  readonly symbol: string;
  readonly target: readonly SymbolIdentity[];
  readonly unresolved: readonly string[];
  readonly unknownValues: readonly StylePropertyOrigin[];
}

const matchesFactory = (
  node: MorphNode,
  factories: readonly PackageExportSelector[],
): boolean =>
  factories.some((selector) => comesFromPackageExport(node, selector)) ||
  (MorphNode.isPropertyAccessExpression(node) &&
    matchesFactory(node.getExpression(), factories));

const intrinsicOf = (
  node: MorphNode | undefined,
  factories: readonly PackageExportSelector[],
): string | undefined => {
  if (node === undefined) return undefined;
  if (MorphNode.isPropertyAccessExpression(node) && matchesFactory(node.getExpression(), factories))
    return node.getName();
  return MorphNode.isStringLiteral(node) || MorphNode.isNoSubstitutionTemplateLiteral(node)
    ? node.getLiteralText()
    : undefined;
};

interface StyleConstruction {
  readonly intrinsic: string | undefined;
  readonly styles: readonly MorphNode[];
  readonly target: MorphNode | undefined;
}

const constructionOf = (
  initializer: Expression,
  factories: readonly PackageExportSelector[],
): StyleConstruction | undefined => {
  if (MorphNode.isTaggedTemplateExpression(initializer)) {
    const tag = initializer.getTag();
    if (MorphNode.isCallExpression(tag) && matchesFactory(tag.getExpression(), factories)) {
      const target = tag.getArguments()[0];
      return { intrinsic: intrinsicOf(target, factories), styles: [initializer.getTemplate()], target };
    }
    if (MorphNode.isPropertyAccessExpression(tag) && matchesFactory(tag.getExpression(), factories))
      return { intrinsic: tag.getName(), styles: [initializer.getTemplate()], target: undefined };
  }
  if (!MorphNode.isCallExpression(initializer)) return undefined;
  const expression = initializer.getExpression();
  if (MorphNode.isCallExpression(expression) && matchesFactory(expression.getExpression(), factories)) {
    const target = expression.getArguments()[0];
    return {
      intrinsic: intrinsicOf(target, factories),
      styles: initializer.getArguments(),
      target,
    };
  }
  return MorphNode.isPropertyAccessExpression(expression) &&
    matchesFactory(expression.getExpression(), factories)
    ? { intrinsic: expression.getName(), styles: initializer.getArguments(), target: undefined }
    : undefined;
};

const sourcePath = (source: SourceFile, rootDirectory: string): string => {
  const normalized = source.getFilePath().replaceAll("\\", "/");
  const root = rootDirectory.replaceAll("\\", "/");
  return normalized.startsWith(`${root}/`) ? normalized.slice(root.length + 1) : normalized;
};

const attributeStyles = (
  attribute: MorphNode,
  selectors: readonly StyleAttributeSelector[],
): readonly MorphNode[] => {
  if (!MorphNode.isJsxAttribute(attribute)) return [];
  const selector = selectors.find(({ name }) => name === attribute.getNameNode().getText());
  const initializer = attribute.getInitializer();
  if (selector === undefined || !MorphNode.isJsxExpression(initializer)) return [];
  const expression = initializer.getExpression();
  if (expression === undefined) return [];
  if (selector.helper === undefined) return [expression];
  if (MorphNode.isCallExpression(expression) && comesFromPackageExport(expression.getExpression(), selector.helper))
    return expression.getArguments();
  return selector.helperMode === "unwrap" ? [expression] : [];
};

const jsxDefinitions = (
  source: SourceFile,
  filePath: string,
  rootDirectory: string,
  selectors: readonly StyleAttributeSelector[],
  isSelector: StyleSelectorPredicate | undefined,
): StyleDefinitionFact[] =>
  source.getDescendantsOfKind(SyntaxKind.JsxAttribute).flatMap((attribute) => {
    const styles = attributeStyles(attribute, selectors);
    if (styles.length === 0) return [];
    const opening = attribute.getFirstAncestor(
      (ancestor) =>
        MorphNode.isJsxOpeningElement(ancestor) || MorphNode.isJsxSelfClosingElement(ancestor),
    );
    if (!MorphNode.isJsxOpeningElement(opening) && !MorphNode.isJsxSelfClosingElement(opening))
      return [];
    const tag = opening.getTagNameNode();
    const values = collectStyleValues(styles, rootDirectory, isSelector);
    const name = attribute.getNameNode().getText();
    const tagName = tag.getText();
    return [{
      calls: [...values.calls].sort(),
      filePath,
      id: `${filePath}#${name}:${String(attribute.getStart())}`,
      intrinsic: jsxIntrinsicName(tag),
      column: attribute.getStart() - attribute.getStartLinePos() + 1,
      endColumn: attribute.getSourceFile().compilerNode.getLineAndCharacterOfPosition(attribute.getEnd()).character + 1,
      endLine: attribute.getSourceFile().compilerNode.getLineAndCharacterOfPosition(attribute.getEnd()).line + 1,
      line: attribute.getStartLineNumber(),
      properties: values.properties,
      symbol: `${tagName}.${name}`,
      target: identitiesOf(tag, rootDirectory),
      unresolved: [...values.unresolved].sort(),
      unknownValues: values.unknownValues,
    }];
  });

const collectStyleDefinitions = (
  project: Project,
  productionFiles: ReadonlySet<string>,
  rootDirectory: string,
  config: StyleQueryConfig,
): StyleDefinitionFact[] =>
  project.getSourceFiles().flatMap((source) => {
    const filePath = sourcePath(source, rootDirectory);
    if (!productionFiles.has(filePath)) return [];
    const declarations = source.getVariableDeclarations().flatMap((declaration) => {
      const initializer = declaration.getInitializer();
      const construction = initializer === undefined
        ? undefined
        : constructionOf(initializer, config.factories);
      if (construction === undefined) return [];
      const values = collectStyleValues(construction.styles, rootDirectory, config.isSelector);
      const symbol = declaration.getName();
      return [{
        calls: [...values.calls].sort(),
        filePath,
        id: `${filePath}#${symbol}`,
        intrinsic: construction.intrinsic,
        column: declaration.getStart() - declaration.getStartLinePos() + 1,
        endColumn: declaration.getSourceFile().compilerNode.getLineAndCharacterOfPosition(declaration.getEnd()).character + 1,
        endLine: declaration.getSourceFile().compilerNode.getLineAndCharacterOfPosition(declaration.getEnd()).line + 1,
        line: declaration.getStartLineNumber(),
        properties: values.properties,
        symbol,
        target: construction.target === undefined
          ? []
          : identitiesOf(construction.target, rootDirectory),
        unresolved: [...values.unresolved].sort(),
        unknownValues: values.unknownValues,
      }];
    });
    return [...declarations, ...jsxDefinitions(
      source,
      filePath,
      rootDirectory,
      config.jsxAttributes ?? [],
      config.isSelector,
    )];
  });

export {
  collectStyleDefinitions,
  styleCapabilitySignature,
  stylePropertySignature,
};
export type {
  StyleAttributeSelector,
  StyleDefinitionFact,
  StylePropertyFact,
  StyleQueryConfig,
  StyleValueFacts,
};
export type { StylePropertyOrigin, StyleScalar, StyleSelectorPredicate } from "./property-metadata";
