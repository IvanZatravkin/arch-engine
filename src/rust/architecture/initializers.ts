/** Purpose: Classify Rust const/static initializer expressions and emit recursive initializer trees. */
import type { RustSyntaxNode } from "../syntax";

import { normalizeFragment } from "./signatures";
import {
  calleeName, namedParts, spanOf,
  type Frame, type RustArchitectureDeclaration, type RustArchitectureSite, type RustInitializerKind,
} from "./support";

const LITERAL_NODES = new Set([
  "integer_literal", "float_literal", "string_literal", "raw_string_literal",
  "char_literal", "boolean_literal", "byte_string_literal", "raw_byte_string_literal",
  "c_string_literal", "raw_c_string_literal", "unit_expression",
]);

const PATH_NODES = new Set(["identifier", "scoped_identifier", "self", "super", "crate"]);

export interface ExprClassification {
  readonly initializerKind: RustInitializerKind;
  readonly initializerType?: string;
  readonly valuePath?: string;
  readonly containerNode?: RustSyntaxNode;
}

const unwrapReference = (expr: RustSyntaxNode): RustSyntaxNode => {
  let current = expr;
  while (current.type === "reference_expression") {
    const inner = current.childForFieldName("value");
    if (inner === null) break;
    current = inner;
  }
  return current;
};

/** Classifies an initializer expression for `const` and `static` declarations. */
export const classifyExpr = (expr: RustSyntaxNode): ExprClassification => {
  const node = unwrapReference(expr);
  if (node.type === "struct_expression") {
    const name = node.childForFieldName("name");
    return { containerNode: node, initializerKind: "struct", ...(name === null ? {} : { initializerType: calleeName(name) }) };
  }
  if (node.type === "array_expression") return { containerNode: node, initializerKind: "array" };
  if (node.type === "tuple_expression") return { containerNode: node, initializerKind: "tuple" };
  if (node.type === "call_expression" || node.type === "method_call_expression") return { initializerKind: "call" };
  if (node.type === "macro_invocation") return { initializerKind: "macro" };
  if (["block", "async_block", "const_block", "unsafe_block"].includes(node.type)) return { initializerKind: "block" };
  if (node.type === "closure_expression") return { initializerKind: "other" };
  if (LITERAL_NODES.has(node.type)) return { initializerKind: "literal" };
  if (node.type === "unary_expression" && node.children[0]?.type === "-" &&
    (node.namedChildren[0]?.type === "integer_literal" || node.namedChildren[0]?.type === "float_literal")) {
    return { initializerKind: "literal" };
  }
  if (PATH_NODES.has(node.type)) return { initializerKind: "path", valuePath: calleeName(node) };
  return { initializerKind: "other" };
};

/** Recursively emits `site:initializer` nodes for struct, array, and tuple initializers. */
export const collectInitializerTree = (
  containerNode: RustSyntaxNode,
  parentSiteIdentity: string | undefined,
  decl: RustArchitectureDeclaration,
  frame: Frame,
  filePath: string,
  sites: RustArchitectureSite[],
): void => {
  const emit = (spanNode: RustSyntaxNode, exprNode: RustSyntaxNode, extra: { readonly fieldName?: string; readonly index?: number }): void => {
    const info = classifyExpr(exprNode);
    const span = spanOf(spanNode, filePath);
    sites.push({
      ...span, enclosingFunction: frame.functionName ?? "<module>",
      ...(extra.fieldName === undefined ? {} : { fieldName: extra.fieldName }),
      inCfgTest: decl.inCfgTest, ...(extra.index === undefined ? {} : { index: extra.index }),
      initializerKind: info.initializerKind,
      ...(info.initializerType === undefined ? {} : { initializerType: info.initializerType }),
      kind: "initializer", modulePath: frame.modulePath.join("::"),
      ownerIdentity: decl.identity, ownerQualifiedName: decl.qualifiedName,
      ...(parentSiteIdentity === undefined ? {} : { parentSiteIdentity }),
      text: normalizeFragment(exprNode.text),
      ...(info.valuePath === undefined ? {} : { valuePath: info.valuePath }),
    });
    if (info.containerNode !== undefined) {
      const nextParent = `${filePath}#${span.line}:${span.column}:${span.endLine}:${span.endColumn}`;
      collectInitializerTree(info.containerNode, nextParent, decl, frame, filePath, sites);
    }
  };

  if (containerNode.type === "struct_expression") {
    const body = containerNode.childForFieldName("body");
    if (body === null) return;
    for (const child of namedParts(body)) {
      if (child.type === "field_initializer") {
        const fieldNode = child.childForFieldName("field");
        const valNode = child.childForFieldName("value");
        if (fieldNode !== null && valNode !== null) emit(child, valNode, { fieldName: fieldNode.text });
      } else if (child.type === "shorthand_field_initializer") {
        const ident = namedParts(child)[0];
        if (ident !== undefined) emit(child, ident, { fieldName: ident.text });
      } else if (child.type === "base_field_initializer") {
        const valNode = namedParts(child)[0];
        if (valNode !== undefined) emit(child, valNode, { fieldName: ".." });
      }
    }
    return;
  }
  if (containerNode.type === "array_expression" || containerNode.type === "tuple_expression") {
    const lengthNode = containerNode.type === "array_expression" ? containerNode.childForFieldName("length") : null;
    const elements = namedParts(containerNode);
    if (lengthNode !== null) {
      const first = elements[0];
      if (first !== undefined && (first.startPosition.row !== lengthNode.startPosition.row || first.startPosition.column !== lengthNode.startPosition.column)) {
        emit(first, first, { index: 0 });
      }
      return;
    }
    for (let index = 0; index < elements.length; index += 1) emit(elements[index]!, elements[index]!, { index });
  }
};
