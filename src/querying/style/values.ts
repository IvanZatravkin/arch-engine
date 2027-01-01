/** Purpose: Collect style definitions selected by consumer-supplied framework syntax. */
import * as ast from "typescript7/ast";

import { jsxIntrinsicName } from "../jsx";
import type { QuerySession } from "../ts7-session";
import { isChecked, selectedSource } from "../ts7-session-syntax";
import type { PackageExportSelector, SymbolIdentity } from "../ts7-symbols";

import { styleBindings, type StyleBindings } from "./bindings";
import { originOf, type StylePropertyOrigin, type StyleScalar, type StyleSelectorPredicate } from "./property-metadata";
import { collectStyleValues } from "./value-walker";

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
  node: ast.Node, factories: readonly PackageExportSelector[], lookup: StyleBindings,
): boolean =>
  factories.some((selector) => lookup.matches(node, selector)) ||
  (ast.isPropertyAccessExpression(node) && matchesFactory(node.expression, factories, lookup));

interface StyleConstruction {
  readonly intrinsic: string | undefined;
  readonly styles: readonly ast.Node[];
  readonly target: ast.Node | undefined;
}

function constructionOf(
  initializer: ast.Expression, factories: readonly PackageExportSelector[], lookup: StyleBindings,
): StyleConstruction | undefined {
  if (!ast.isTaggedTemplateExpression(initializer) && !ast.isCallExpression(initializer)) return undefined;
  const expression = ast.isCallExpression(initializer) ? initializer.expression : initializer.tag;
  const styles = ast.isCallExpression(initializer) ? initializer.arguments : [initializer.template];
  if (ast.isCallExpression(expression) && matchesFactory(expression.expression, factories, lookup)) {
    const target = expression.arguments[0];
    const intrinsic = target && ast.isPropertyAccessExpression(target) && matchesFactory(target.expression, factories, lookup)
      ? target.name.text
      : target && ast.isStringLiteralLikeNode(target) ? target.text : undefined;
    return { intrinsic, styles, target };
  }
  if (ast.isPropertyAccessExpression(expression) && matchesFactory(expression.expression, factories, lookup))
    return { intrinsic: expression.name.text, styles, target: undefined };
  return undefined;
}

function attributeStyles(
  attribute: ast.JsxAttribute, selectors: readonly StyleAttributeSelector[], lookup: StyleBindings,
): readonly ast.Node[] {
  const selector = selectors.find(({ name }) => name === attribute.name.getText());
  const { initializer } = attribute;
  if (!selector || !initializer || !ast.isJsxExpression(initializer) || !initializer.expression) return [];
  const expression = initializer.expression;
  if (!selector.helper) return [expression];
  if (ast.isCallExpression(expression) && lookup.matches(expression.expression, selector.helper))
    return expression.arguments;
  return selector.helperMode === "unwrap" ? [expression] : [];
}

function definition(
  lookup: StyleBindings, isSelector: StyleSelectorPredicate | undefined, node: ast.Node, symbol: string,
  id: string, { styles, intrinsic, target }: StyleConstruction,
): StyleDefinitionFact {
  const values = collectStyleValues(styles, lookup, isSelector);
  return {
    ...originOf(node, lookup),
    calls: [...values.calls].sort(),
    id, intrinsic, symbol,
    properties: values.properties,
    target: target ? lookup.identities(target) : [],
    unresolved: [...values.unresolved].sort(),
    unknownValues: values.unknownValues,
  };
}

function collectFile(
  session: QuerySession, filePath: string, root: string, config: StyleQueryConfig,
): StyleDefinitionFact[] {
  if (!/\.[cm]?[jt]sx?$/iu.test(filePath)) return [];
  const source = selectedSource(session, filePath);
  const checked = isChecked(session, source);
  const lookup = styleBindings(session, root, checked);
  const declarations: ast.VariableDeclaration[] = [];
  const attributes: { attribute: ast.JsxAttribute; tag: ast.Node }[] = [];
  const selectors = config.jsxAttributes ?? [];
  const candidates: ast.Node[] = [];
  for (const statement of source.statements) {
    if (!ast.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      const value = declaration.initializer;
      if (!value || (!ast.isCallExpression(value) && !ast.isTaggedTemplateExpression(value))) continue;
      declarations.push(declaration);
      const callee = ast.isCallExpression(value) ? value.expression : value.tag;
      candidates.push(ast.isCallExpression(callee) ? callee.expression : callee);
    }
  }
  const visit = (node: ast.Node): void => {
    if (ast.isJsxAttribute(node) && selectors.some(({ name }) => name === node.name.getText())) {
      const opening = node.parent.parent;
      if (ast.isJsxOpeningLikeElement(opening)) {
        attributes.push({ attribute: node, tag: opening.tagName });
        candidates.push(opening.tagName);
        if (node.initializer) candidates.push(node.initializer);
      }
    }
    node.forEachChild(visit);
  };
  if (selectors.length) visit(source);
  lookup.prime(candidates);
  const results: StyleDefinitionFact[] = [];
  for (const declaration of declarations) {
    const construction = constructionOf(declaration.initializer!, config.factories, lookup);
    if (!construction) continue;
    const symbol = declaration.name.getText();
    results.push(definition(lookup, config.isSelector, declaration, symbol, `${filePath}#${symbol}`, construction));
  }
  for (const { attribute, tag } of attributes) {
    const styles = attributeStyles(attribute, selectors, lookup);
    if (!styles.length) continue;
    const name = attribute.name.getText();
    results.push(definition(lookup, config.isSelector, attribute, `${tag.getText()}.${name}`,
      `${filePath}#${name}:${attribute.getStart()}`, { styles, intrinsic: jsxIntrinsicName(tag), target: tag }));
  }
  return results;
}

const collectStyleDefinitions = (
  session: QuerySession, productionFiles: ReadonlySet<string>, root: string, config: StyleQueryConfig,
): StyleDefinitionFact[] => [...productionFiles].flatMap((file) => collectFile(session, file, root, config));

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
