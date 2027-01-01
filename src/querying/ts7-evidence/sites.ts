/** Purpose: Select review and legacy occurrences from the same ordered syntax index. */
import * as astNs from "typescript7/ast";
import type { Node } from "typescript7/ast";
import type { SymbolObservation } from "../typescript-evidence";
import { nameNode } from "./declarations";

const {
  SyntaxKind, isBindingElement, isBreakOrContinueStatement, isElementAccessExpression,
  isExpressionWithTypeArguments, isHeritageClause, isIdentifier, isImportClause,
  isImportEqualsDeclaration, isImportOrExportSpecifier, isImportTypeNode, isJsxAttribute,
  isJsxNamespacedName, isLabeledStatement, isMetaProperty, isNamespaceExport,
  isNamespaceImport, isNumericLiteral, isObjectBindingPattern, isPartOfTypeNode,
  isQualifiedName, isStringLiteral, isStringLiteralLikeNode,
  isTypeQueryNode, isTypeReferenceNode,
} = astNs;
const {
  AsExpression, BindingElement, CallExpression, ElementAccessExpression,
  ExpressionWithTypeArguments, Identifier, ImportKeyword, JsxClosingElement,
  JsxOpeningElement, JsxSelfClosingElement, NewExpression, NonNullExpression,
  ParenthesizedExpression, PropertyAccessExpression, QualifiedName, SatisfiesExpression,
  ShorthandPropertyAssignment, SourceFile, TypeAssertionExpression, TypeReference,
} = SyntaxKind;

export interface Site {
  readonly node: Node;
  readonly operand: Node;
  readonly kind: SymbolObservation["kind"];
  readonly review: boolean;
  readonly legacy: boolean;
  readonly property?: { readonly source: Node; readonly key: string };
}

export function operandOf(input: Node): Node {
  let node = input;
  for (;;) {
    switch (node.kind) {
      case ParenthesizedExpression:
      case AsExpression:
      case TypeAssertionExpression:
      case NonNullExpression:
      case SatisfiesExpression:
        node = (node as astNs.ParenthesizedExpression).expression;
        continue;
      default:
        return node;
    }
  }
}

export function accessRoot(input: Node): Node {
  let node = input;
  for (;;) {
    switch (node.kind) {
      case PropertyAccessExpression:
      case ElementAccessExpression:
        node = (node as astNs.PropertyAccessExpression | astNs.ElementAccessExpression).expression;
        continue;
      case QualifiedName:
        node = (node as astNs.QualifiedName).left;
        continue;
      default:
        return node;
    }
  }
}

export function literalKey(node: Node) {
  if (node.kind !== ElementAccessExpression) return undefined;
  const key = (node as astNs.ElementAccessExpression).argumentExpression;
  return isStringLiteralLikeNode(key) || isNumericLiteral(key) ? key : undefined;
}

function markAccess(node: Node, handled: Set<Node>, markRoot: boolean): void {
  for (;;) {
    const kind = node.kind;
    if (kind === QualifiedName) {
      const qn = node as astNs.QualifiedName;
      handled.add(qn);
      handled.add(qn.right);
      node = qn.left;
    } else if (kind === PropertyAccessExpression || kind === ElementAccessExpression) {
      handled.add(node);
      if (kind === PropertyAccessExpression) handled.add((node as astNs.PropertyAccessExpression).name);
      const key = literalKey(node);
      if (key) handled.add(key);
      node = (node as astNs.PropertyAccessExpression | astNs.ElementAccessExpression).expression;
    } else {
      break;
    }
  }
  if (markRoot) handled.add(node);
}

const isReference = (node: Node): boolean => {
  switch (node.kind) {
    case PropertyAccessExpression:
    case QualifiedName:
    case ShorthandPropertyAssignment:
      return true;
    case ElementAccessExpression:
      return literalKey(node) !== undefined;
    case Identifier:
      break;
    default:
      return false;
  }
  const { parent } = node;
  if (isImportOrExportSpecifier(parent) || isImportClause(parent) || isNamespaceImport(parent) ||
    isNamespaceExport(parent) || isImportEqualsDeclaration(parent) || isJsxAttribute(parent) ||
    isJsxNamespacedName(parent) || isMetaProperty(parent) || isLabeledStatement(parent) ||
    isBreakOrContinueStatement(parent)) return false;
  if (isQualifiedName(parent) && parent.right === node) return false;
  if (isBindingElement(parent) && parent.propertyName === node) return false;
  return nameNode(parent) !== node;
};

export function planSites(nodes: readonly Node[]): Site[] {
  const result: Site[] = [];
  const callees = new Set<Node>();
  const handled = new Set<Node>();
  let closing: Node | undefined;
  for (const node of nodes) {
    const nodeKind = node.kind;
    if (nodeKind === SourceFile) {
      closing = undefined;
      continue;
    }
    if (nodeKind === JsxClosingElement) closing = node;
    if (closing && node.end <= closing.end) continue;
    if (nodeKind === CallExpression || nodeKind === NewExpression) {
      const call = node as astNs.CallExpression | astNs.NewExpression;
      const operand = operandOf(call.expression);
      callees.add(operand);
      markAccess(operand, handled, operand.kind === Identifier);
      if (operand.kind === ImportKeyword) continue;
      const key = literalKey(operand);
      result.push({
        node, operand, kind: nodeKind === NewExpression ? "construct" : "call", review: true, legacy: true,
        ...(key && operand.kind === ElementAccessExpression
          ? { property: { source: (operand as astNs.ElementAccessExpression).expression, key: key.text } } : {}),
      });
      continue;
    }
    if ((nodeKind === ExpressionWithTypeArguments || nodeKind === TypeReference) && isHeritageClause(node.parent)) {
      // The type name also has its own type-reference occurrence, distinct from the full heritage span.
      const operand = isTypeReferenceNode(node) ? node.typeName : (node as astNs.ExpressionWithTypeArguments).expression;
      if (isExpressionWithTypeArguments(node)) markAccess(operand, handled, false);
      result.push({ node, operand, kind: "heritage", review: true, legacy: false });
      continue;
    }
    if (nodeKind === JsxOpeningElement || nodeKind === JsxSelfClosingElement) {
      const jsx = node as astNs.JsxOpeningElement | astNs.JsxSelfClosingElement;
      markAccess(jsx.tagName, handled, false);
      const intrinsic = isIdentifier(jsx.tagName) && /^[a-z]/u.test(jsx.tagName.text);
      result.push({ node, operand: jsx.tagName, kind: "jsx", review: true, legacy: !intrinsic });
      continue;
    }
    if (nodeKind === BindingElement && isObjectBindingPattern(node.parent) && !(node as astNs.BindingElement).dotDotDotToken) {
      const binding = node as astNs.BindingElement;
      const operand = binding.propertyName ?? binding.name;
      if (operand && (isIdentifier(operand) || isStringLiteral(operand) || isNumericLiteral(operand))) {
        result.push({
          node, operand, kind: "reference", review: true, legacy: false,
          property: { source: node.parent, key: operand.text },
        });
      }
      continue;
    }
    if (callees.has(node) || !isReference(node)) continue;
    const key = literalKey(node);
    const inType = isPartOfTypeNode(node) || isTypeQueryNode(node.parent) || isImportTypeNode(node.parent);
    result.push({
      node, operand: node, kind: inType ? "type-reference" : "reference", review: !handled.has(node), legacy: true,
      ...(key && isElementAccessExpression(node) ? { property: { source: node.expression, key: key.text } } : {}),
    });
  }
  return result;
}
