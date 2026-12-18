/** Purpose: Capture path and lexical-scope facts for Rust call sites. */
import { calleeName, expressionMacro, receiverName } from "./architecture/support";
import { endOf, type RustSyntaxNode } from "./syntax";

export interface RustRawCallPath {
  readonly file: string;
  readonly scopeKey: string;
  readonly callKind: "function" | "method" | "macro";
  readonly methodName?: string;
  readonly segments: readonly string[];
  readonly text: string;
  readonly endLine: number;
  readonly endColumn: number;
}

const pathSegments = (node: RustSyntaxNode): readonly string[] => {
  if (["generic_function", "generic_type", "generic_type_with_turbofish"].includes(node.type)) {
    return pathSegments(node.namedChildren[0] ?? node);
  }
  if (["identifier", "crate", "self", "super"].includes(node.type)) return [node.text];
  if (node.type !== "scoped_identifier") return [];
  const name = node.childForFieldName("name");
  if (name === null) return [];
  const path = node.childForFieldName("path");
  if (path === null) return [...(node.children[0]?.text === "::" ? ["::"] : []), name.text];
  const prefix = pathSegments(path);
  return prefix.length === 0 ? [] : [...prefix, ...pathSegments(name)];
};

const position = (node: RustSyntaxNode) => {
  const end = endOf(node);
  return {
    endColumn: end.endColumn ?? node.startPosition.column + 1,
    endLine: end.endLine ?? node.startPosition.row + 1,
  };
};

/** Collects the call nodes owned by one module, leaving inline `mod` bodies to their own ModNode. */
export const collectRawCallPaths = (
  root: RustSyntaxNode,
  file: string,
  moduleScopeKey: string,
): readonly RustRawCallPath[] => {
  const calls: RustRawCallPath[] = [];
  const visit = (
    node: RustSyntaxNode,
    parent: RustSyntaxNode | undefined,
    grandparent: RustSyntaxNode | undefined,
    scopeKey: string,
  ): void => {
    if (["attribute_item", "inner_attribute_item", "line_comment", "block_comment", "token_tree"].includes(node.type)) return;
    if (node !== root && node.type === "mod_item") return;
    const callScope = node.type === "block" ? `${scopeKey}:${node.startPosition.row}:${node.startPosition.column}` : scopeKey;
    const functionNode = node.type === "call_expression" ? node.childForFieldName("function") : null;
    const callee = functionNode?.type === "generic_function" ? functionNode.namedChildren[0] : functionNode;
    if (node.type === "call_expression") {
      const path = callee ?? node;
      const segments = pathSegments(path);
      const methodName = functionNode?.type === "field_expression" ? functionNode.childForFieldName("field")?.text : undefined;
      calls.push({
        ...position(node), callKind: segments.length === 0 ? "method" : "function", file,
        scopeKey: callScope, segments, text: calleeName(path), ...(methodName === undefined ? {} : { methodName }),
      });
    } else if (node.type === "method_call_expression") {
      const method = node.childForFieldName("method");
      const receiver = node.childForFieldName("receiver");
      calls.push({
        ...position(node), callKind: "method", file, scopeKey: callScope, segments: [],
        text: `${receiver === null ? "" : receiverName(receiver) ?? ""}.${method?.text ?? "<method>"}`,
        ...(method === null ? {} : { methodName: method.text }),
      });
    } else if (node.type === "macro_invocation" && expressionMacro(node, parent, grandparent)) {
      const path = node.childForFieldName("macro") ?? node.namedChildren.find(({ type }) => type !== "token_tree");
      const segments = path === undefined ? [] : pathSegments(path);
      calls.push({
        ...position(node), callKind: "macro", file, scopeKey: callScope, segments,
        text: `${path === undefined ? "<expr>" : calleeName(path)}!`,
      });
    }
    for (const child of node.namedChildren) visit(child, node, parent, callScope);
  };
  visit(root, undefined, undefined, moduleScopeKey);
  return calls;
};
