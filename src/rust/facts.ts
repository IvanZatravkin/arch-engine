/** Purpose: Collect declaration, test-module and string-literal facts from Rust syntax trees. */
import type { SourceDeclarationFact, SourceDeclarationKind, SourceModuleAst } from "../querying";

import { isPositiveCfgTest, itemsOf, spanOf, type RustSyntaxNode } from "./syntax";

/** A string literal; `inMacro` marks literals inside macro arguments, such as `format!` and `query!`. */
export interface RustStringLiteralFact {
  readonly kind: "string-literal";
  readonly filePath: string;
  readonly line: number;
  readonly column: number;
  readonly endLine?: number;
  readonly endColumn?: number;
  /** The text between the quotes, with escapes unprocessed; raw strings and byte strings lose their delimiters. */
  readonly text: string;
  readonly inMacro: boolean;
  /** Inside an item marked `#[cfg(test)]` or `#[test]`; file-level only, so a `mod tests;` file is not marked. */
  readonly inTestCode: boolean;
}

/** A `#[cfg(test)] mod`; `inline` is true for `mod tests { … }` and false for `mod tests;` in its own file. */
export interface RustTestModuleFact {
  readonly kind: "test-module";
  readonly filePath: string;
  readonly line: number;
  readonly column: number;
  readonly endLine?: number;
  readonly endColumn?: number;
  readonly inline: boolean;
}

export type RustSyntaxFact = RustStringLiteralFact | RustTestModuleFact;

/** `struct` and `union` map to "class", `trait` to "interface" and `mod` to "namespace" so no fact type widens. */
const declarationKinds: Readonly<Record<string, SourceDeclarationKind>> = {
  const_item: "variable",
  enum_item: "enum",
  function_item: "function",
  mod_item: "namespace",
  static_item: "variable",
  struct_item: "class",
  trait_item: "interface",
  type_item: "type",
  union_item: "class",
};

const isPassThroughItem = (node: RustSyntaxNode): boolean =>
  node.type === "use_declaration" || (node.type === "mod_item" && node.childForFieldName("body") === null);

/** Declarations at file level; `exported` is exactly `pub`, so `pub(crate)` and `pub(super)` items are not exported. */
export const moduleAst = (root: RustSyntaxNode, filePath: string, ends = false, attributeAnchoredSpans = false): SourceModuleAst => {
  const items = itemsOf(root);
  const declarations = items.flatMap(({ node, outerAnchor }): SourceDeclarationFact[] => {
    const kind = declarationKinds[node.type];
    const name = node.childForFieldName("name")?.text;
    if (kind === undefined || name === undefined) return [];
    const visibility = node.namedChildren.find(({ type }) => type === "visibility_modifier");
    const position = spanOf(node, ends, attributeAnchoredSpans ? outerAnchor : undefined);
    return [{ ...position, defaultExport: false, exported: visibility?.text === "pub", filePath, identityColumn: node.startPosition.column + 1,
      identityLine: node.startPosition.row + 1, kind, name }];
  });
  const firstImpure = items.find(({ node }) => !isPassThroughItem(node));
  const rootInCfgTest = root.namedChildren.some(
    (child) => child.type === "inner_attribute_item" && isPositiveCfgTest(child.text),
  );
  const declaresModules = !rootInCfgTest && items.some(({ attributes, node }) =>
    node.type === "mod_item" && node.childForFieldName("body") === null && !attributes.some(isPositiveCfgTest));
  return {
    declarations,
    declaresModules,
    exportedDeclarations: declarations.filter(({ exported }) => exported),
    ...(firstImpure === undefined ? {} : { impureBarrelLine: attributeAnchoredSpans && firstImpure.outerAnchor !== undefined
      ? firstImpure.outerAnchor.startPosition.row + 1 : firstImpure.node.startPosition.row + 1 }),
    passThrough: firstImpure === undefined,
  };
};

/** Collects string literals and `#[cfg(test)]` modules in document order, descending into macro arguments. */
export const syntaxFacts = (
  node: RustSyntaxNode,
  filePath: string,
  ends = false,
  inTestCode = false,
  inMacro = false,
): readonly RustSyntaxFact[] =>
  itemsOf(node).flatMap(({ node: child, test }): readonly RustSyntaxFact[] => {
    if (child.type === "string_literal" || child.type === "raw_string_literal") {
      const text = child.text.slice(child.text.indexOf("\"") + 1, child.text.lastIndexOf("\""));
      return [{ ...spanOf(child, ends), filePath, inMacro, inTestCode: inTestCode || test, kind: "string-literal", text }];
    }
    const own: RustSyntaxFact[] = child.type === "mod_item" && test
      ? [{ ...spanOf(child, ends), filePath, inline: child.childForFieldName("body") !== null, kind: "test-module" }]
      : [];
    return [...own, ...syntaxFacts(child, filePath, ends, inTestCode || test, inMacro || child.type === "token_tree")];
  });
