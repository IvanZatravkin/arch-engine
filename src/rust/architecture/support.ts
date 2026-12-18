/** Purpose: Collect lexical Rust call, unsafe, lint, type-path, member, initializer and ignored-test facts from captured syntax trees. */
import { withoutComments, type RustSyntaxNode } from "../syntax";

export type RustVisibility =
  | "pub"
  | "pub(crate)"
  | "pub(super)"
  | "pub(self)"
  | `pub(in ${string})`
  | "private";

export type RustArchitectureDeclarationKind =
  | "function" | "module" | "trait" | "impl" | "struct" | "union" | "enum" | "type" | "const" | "static";

export interface RustArchitectureOptions {
  readonly rawProdLineCount?: boolean;
  readonly attributeAnchoredSpans?: boolean;
}

export type RustTypeContext =
  | "signature" | "field" | "alias" | "impl" | "trait" | "bound"
  | "local" | "cast" | "turbofish" | "const" | "static" | "struct-expr" | "pattern";

export type RustVariantKind = "unit" | "tuple" | "struct";

export type RustInitializerKind =
  | "struct" | "array" | "tuple" | "call" | "macro" | "literal" | "path" | "block" | "other";

export type RustLintAttributeKind = "allow" | "expect" | "deny" | "forbid" | "warn";

export interface RustArchitectureSpan {
  readonly filePath: string;
  readonly line: number;
  readonly column: number;
  readonly endLine: number;
  readonly endColumn: number;
}

export interface RustModuleMetrics {
  readonly hasDoc: boolean;
  readonly docHidden?: true;
  readonly lineCount: number;
  readonly prodLineCount: number;
  readonly prodCodeLineCount: number;
  readonly rawProdLineCount?: number;
  readonly hasUseAfterItem: boolean;
  readonly firstUseAfterItemLine?: number;
}

export interface RustArchitectureDeclaration extends RustArchitectureSpan {
  readonly kind: RustArchitectureDeclarationKind;
  readonly identity: string;
  readonly identityLine: number;
  readonly identityColumn: number;
  readonly parentIdentity?: string;
  readonly name: string;
  readonly qualifiedName: string;
  readonly parentQualifiedName?: string;
  readonly exported: boolean;
  readonly visibility: RustVisibility;
  readonly hasDoc: boolean;
  readonly docHidden?: true;
  readonly inCfgTest: boolean;
  readonly modulePath: string;
  readonly modulePathKnown?: boolean;
  readonly signature?: string;
  readonly inline?: boolean;
  readonly typeText?: string;
  readonly hasInitializer?: boolean;
  readonly initializerKind?: RustInitializerKind;
  readonly initializerType?: string;
  readonly valuePath?: string;
}

export interface RustArchitectureMember extends RustArchitectureSpan {
  readonly kind: "field" | "variant";
  readonly identity: string;
  readonly parentIdentity: string;
  readonly parentQualifiedName: string;
  readonly name: string;
  readonly qualifiedName: string;
  readonly visibility?: RustVisibility;
  readonly hasDoc: boolean;
  readonly docHidden?: true;
  readonly inCfgTest: boolean;
  readonly typeText?: string;
  readonly variantKind?: RustVariantKind;
  readonly discriminant?: string;
}

export interface RustArchitectureSite extends RustArchitectureSpan {
  readonly kind: "call" | "unsafe" | "lint-attribute" | "ignored-test" | "type-reference" | "initializer";
  readonly identityLine?: number;
  readonly identityColumn?: number;
  readonly ownerQualifiedName?: string;
  readonly ownerIdentity?: string;
  readonly modulePath?: string;
  readonly callKind?: "function" | "method" | "macro";
  readonly inLoop?: boolean;
  readonly inCfgTest?: boolean;
  readonly enclosingFunction?: string;
  readonly text?: string;
  readonly writtenOperand?: string;
  readonly unsafeKind?: "fn" | "block" | "impl" | "trait";
  readonly attributeKind?: RustLintAttributeKind;
  readonly attributeSpan?: RustArchitectureSpan;
  readonly lintNames?: readonly string[];
  readonly lintName?: string;
  readonly inner?: boolean;
  readonly reason?: string;
  readonly functionName?: string;
  readonly typeContext?: RustTypeContext;
  readonly writtenType?: string;
  readonly isTypeParameter?: boolean;
  readonly initializerKind?: RustInitializerKind;
  readonly initializerType?: string;
  readonly fieldName?: string;
  readonly index?: number;
  readonly valuePath?: string;
  readonly parentSiteIdentity?: string;
}

export interface RustArchitectureLimit {
  readonly detail: string;
  readonly families: readonly string[];
}

export interface RustArchitectureFileFacts {
  readonly filePath: string;
  readonly module?: RustModuleMetrics;
  readonly declarations: readonly RustArchitectureDeclaration[];
  readonly members: readonly RustArchitectureMember[];
  readonly sites: readonly RustArchitectureSite[];
  readonly limits: readonly RustArchitectureLimit[];
}

export const allFamilies = [
  "site:call", "site:unsafe", "site:lint-attribute", "site:ignored-test",
  "site:type-reference", "site:initializer", "member", "rust:architecture",
] as const;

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

export const expressionMacro = (
  node: RustSyntaxNode,
  parent: RustSyntaxNode | undefined,
  grandparent: RustSyntaxNode | undefined,
): boolean => {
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

export const spanOf = (node: RustSyntaxNode, filePath: string, start: RustSyntaxNode = node): RustArchitectureSpan => ({
  column: start.startPosition.column + 1,
  endColumn: (node.endPosition?.column ?? node.startPosition.column) + 1,
  endLine: (node.endPosition?.row ?? node.startPosition.row) + 1,
  filePath,
  line: start.startPosition.row + 1,
});

export const namedParts = (node: RustSyntaxNode): readonly RustSyntaxNode[] =>
  node.namedChildren.filter(({ type }) => type !== "line_comment" && type !== "block_comment");

export const calleeName = (node: RustSyntaxNode): string => {
  if (node.type === "generic_function" || node.type === "generic_type" || node.type === "generic_type_with_turbofish") {
    return calleeName(namedParts(node)[0] ?? node);
  }
  if (node.type === "parenthesized_expression") return calleeName(namedParts(node)[0] ?? node);
  if (node.type === "field_expression") {
    const [base, ...members] = namedParts(node);
    const member = members.at(-1);
    if (base === undefined || member === undefined) return "<expr>";
    const receiver = receiverName(base);
    return receiver === undefined ? member.text : `${receiver}.${member.text}`;
  }
  if (node.type === "scoped_identifier" || node.type === "scoped_type_identifier") {
    const name = node.childForFieldName("name") ?? namedParts(node).at(-1);
    if (name === undefined) return "<expr>";
    const path = node.childForFieldName("path");
    if (path === null) return `${node.children[0]?.type === "::" ? "::" : ""}${calleeName(name)}`;
    if (path.type === "bracketed_type") {
      const trait = namedParts(path)[0]?.childForFieldName("alias");
      return `${trait === null || trait === undefined ? "::" : `${calleeName(trait)}::`}${calleeName(name)}`;
    }
    return `${calleeName(path)}::${calleeName(name)}`;
  }
  if (node.type === "bracketed_type") return "";
  if (node.type === "call_expression") return "<expr>";
  if (["identifier", "type_identifier", "primitive_type", "crate", "self", "super"].includes(node.type)) return node.text;
  return "<expr>";
};

export const receiverName = (node: RustSyntaxNode): string | undefined => {
  if (node.type === "generic_function" || node.type === "generic_type") return receiverName(namedParts(node)[0] ?? node);
  if (node.type === "identifier" || node.type === "self") return node.text;
  if (node.type === "scoped_identifier" || node.type === "scoped_type_identifier") return node.childForFieldName("name")?.text;
  if (node.type === "field_expression") {
    const [base, ...members] = namedParts(node);
    const member = members.at(-1);
    const receiver = base === undefined ? undefined : receiverName(base);
    return member === undefined ? receiver : receiver === undefined ? member.text : `${receiver}.${member.text}`;
  }
  return undefined;
};

export const ownName = (node: RustSyntaxNode): string | undefined => node.childForFieldName("name")?.text;
export const isNamedFunction = (node: RustSyntaxNode): boolean => node.type === "function_item" || node.type === "function_signature_item";

export const visibilityFromModifier = (modifier: RustSyntaxNode | undefined): RustVisibility => {
  if (modifier === undefined) return "private";
  const clean = withoutComments(modifier.text).replace(/\s+/gu, " ").trim();
  if (clean === "pub") return "pub";
  const match = /^pub\s*\(\s*([\s\S]*?)\s*\)$/u.exec(clean);
  if (match === null) return "private";
  const inner = match[1]!.replace(/\s*::\s*/gu, "::").replace(/\s+/gu, " ").trim();
  if (inner === "crate") return "pub(crate)";
  if (inner === "super") return "pub(super)";
  if (inner === "self") return "pub(self)";
  return `pub(in ${inner.startsWith("in ") ? inner.slice(3).trim() : inner})` as RustVisibility;
};

export const visibilityOf = (node: RustSyntaxNode): RustVisibility =>
  visibilityFromModifier(node.namedChildren.find(({ type }) => type === "visibility_modifier"));

export interface Frame {
  readonly owner?: string;
  readonly ownerIdentity?: string;
  readonly functionName?: string;
  readonly modulePath: readonly string[];
  readonly modulePathKnown?: boolean;
  readonly inBlock?: boolean;
  readonly scopePath: readonly string[];
  readonly typeParams: ReadonlySet<string>;
  readonly inLoop: boolean;
  readonly inCfgTest: boolean;
  readonly inImpl?: boolean;
  readonly memberContext: boolean;
}

export const familyLimit = (detail: string, families: readonly string[] = allFamilies): RustArchitectureLimit => ({ detail, families });

const unsafeToken = (node: RustSyntaxNode): RustSyntaxNode | undefined =>
  node.children.find(({ type }) => type === "unsafe") ??
  node.children.map((child) => unsafeToken(child)).find((child) => child !== undefined);

export const hasUnsafeModifier = (node: RustSyntaxNode): RustSyntaxNode | undefined => {
  if (node.type === "unsafe_block" || node.type === "impl_item" || node.type === "trait_item") {
    return node.children.find(({ type }) => type === "unsafe");
  }
  const modifier = node.namedChildren.find(({ type }) => type === "function_modifiers" || type === "impl_modifiers" || type === "trait_modifiers");
  return modifier === undefined ? undefined : unsafeToken(modifier);
};

export const declarationIdentity = (qualifiedName: string, line: number, column: number): string =>
  `${qualifiedName}@${line}:${column}`;
