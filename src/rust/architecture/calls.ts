/** Purpose: Collect syntactic Rust call and expression-macro sites from CST nodes. */
import type { RustSyntaxNode } from "../syntax";

import { calleeName, receiverName, spanOf, type Frame, type RustArchitectureSite } from "./support";

export const sameNode = (left: RustSyntaxNode, right: RustSyntaxNode): boolean => left === right ||
  (left.endPosition !== undefined && right.endPosition !== undefined &&
    left.startPosition.row === right.startPosition.row && left.startPosition.column === right.startPosition.column &&
    left.endPosition.row === right.endPosition.row && left.endPosition.column === right.endPosition.column);

const expressionContainers = new Set([
  "array_expression", "assignment_expression", "async_block", "await_expression", "binary_expression", "block",
  "break_expression", "call_expression", "const_block", "continue_expression", "field_expression",
  "if_expression", "index_expression", "loop_expression", "match_expression", "method_call_expression",
  "parenthesized_expression", "range_expression", "reference_expression", "return_expression", "try_expression",
  "tuple_expression", "unary_expression", "unsafe_block", "while_expression", "yield_expression", "compound_assignment_expr", "let_chain",
]);

const expressionMacro = (node: RustSyntaxNode, parent: RustSyntaxNode | undefined, grandparent: RustSyntaxNode | undefined): boolean => {
  if (parent?.type === "expression_statement") {
    return ["async_block", "block", "const_block", "unsafe_block"].includes(grandparent?.type ?? "") &&
      sameNode(parent.namedChildren[0] ?? node, node);
  }
  if (parent?.type === "arguments" || parent?.type === "base_field_initializer") return true;
  if (parent?.type === "closure_expression") {
    const body = parent.childForFieldName("body");
    return body !== null && sameNode(body, node);
  }
  if (parent !== undefined) {
    const valueFields: Readonly<Record<string, readonly string[]>> = {
      array_type: ["length"], const_item: ["value"], enum_variant: ["value"], field_initializer: ["value"],
      for_expression: ["value"], let_condition: ["value"], let_declaration: ["value"], match_arm: ["value"],
      match_pattern: ["condition"], static_item: ["value"], type_cast_expression: ["value"],
    };
    const fields = valueFields[parent.type];
    if (fields !== undefined) return fields.some((field) => {
      const value = parent.childForFieldName(field);
      return value !== null && sameNode(value, node);
    });
  }
  return parent !== undefined && expressionContainers.has(parent.type);
};

/** Emits a syntactic call or expression-macro site when `node` represents an invocation. */
export const collectCallSite = (
  node: RustSyntaxNode,
  parent: RustSyntaxNode | undefined,
  grandparent: RustSyntaxNode | undefined,
  siteAnchor: RustSyntaxNode | undefined,
  outer: readonly RustSyntaxNode[],
  current: Frame,
  currentOwner: string | undefined,
  currentOwnerIdentity: string | undefined,
  filePath: string,
  source: string,
  sourceOffset: (pos: { readonly row: number; readonly column: number }) => number,
  sites: RustArchitectureSite[],
): void => {
  if (node.type !== "call_expression" && node.type !== "method_call_expression" &&
    !(node.type === "macro_invocation" && expressionMacro(node, parent, grandparent))) return;
  const macro = node.type === "macro_invocation";
  const writtenCallee = macro || node.type === "method_call_expression" ? undefined : node.childForFieldName("function");
  const genericCallee = writtenCallee?.type === "generic_function" ? writtenCallee.namedChildren[0] : writtenCallee;
  const method = node.type === "method_call_expression" ||
    (genericCallee?.type === "field_expression" && writtenCallee?.type !== "parenthesized_expression");
  const field = method ? genericCallee?.namedChildren.filter(({ type }) => type !== "line_comment" && type !== "block_comment") : undefined;
  const macroPath = macro ? node.namedChildren.find(({ type }) => type !== "line_comment" && type !== "block_comment" && type !== "token_tree") : undefined;
  const bang = macro ? node.children.find(({ type }) => type === "!") : undefined;
  const operand = (macro ? macroPath : method ? field?.at(-1) ?? node.childForFieldName("method") ?? undefined : writtenCallee) ?? undefined;
  const receiverNode = method ? node.childForFieldName("receiver") ?? field?.[0] : undefined;
  const methodName = method ? operand?.text : undefined;
  const receiver = receiverNode === null || receiverNode === undefined ? undefined : receiverName(receiverNode);
  const text = macro ? `${operand === undefined ? "<expr>" : calleeName(operand)}!` : method ? `${receiver ?? ""}.${methodName ?? "<method>"}` :
    operand === undefined ? "<expr>" : calleeName(operand);
  const writtenOperand = macro
    ? (bang?.endPosition === undefined ? `${macroPath?.text ?? "<expr>"}${bang?.text ?? ""}` : source.slice(sourceOffset(node.startPosition), sourceOffset(bang.endPosition)))
    : method ? (writtenCallee?.text ?? `${receiverNode?.text ?? ""}.${methodName ?? "<method>"}`) : (writtenCallee?.text ?? node.text);
  sites.push({
    ...spanOf(node, filePath, macro ? node : siteAnchor ?? outer[0] ?? node),
    callKind: macro ? "macro" : method ? "method" : "function",
    enclosingFunction: current.functionName ?? "<module>",
    inCfgTest: current.inCfgTest,
    inLoop: current.inLoop,
    kind: "call",
    modulePath: current.modulePath.join("::"),
    ...(currentOwner === undefined ? {} : { ownerQualifiedName: currentOwner }),
    ...(currentOwnerIdentity === undefined ? {} : { ownerIdentity: currentOwnerIdentity }),
    text,
    writtenOperand,
  });
};
