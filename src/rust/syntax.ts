/** Purpose: Describe the parser surface the Rust provider reads, so callers inject their own tree-sitter. */
import { diagnosticError, type QueryContext } from "../querying";

/** The part of a web-tree-sitter `Node` the provider reads; the real node satisfies it structurally. */
export interface RustSyntaxNode {
  readonly type: string;
  readonly text: string;
  readonly hasError: boolean;
  readonly startPosition: { readonly row: number; readonly column: number };
  /** Optional so mock parsers still satisfy the interface; tree-sitter's is 0-based with an exclusive column. */
  readonly endPosition?: { readonly row: number; readonly column: number };
  readonly namedChildren: readonly RustSyntaxNode[];
  readonly children: readonly RustSyntaxNode[];
  childForFieldName(name: string): RustSyntaxNode | null;
}

export interface RustSyntaxTree {
  readonly rootNode: RustSyntaxNode;
  delete?(): void;
}

/**
 * A synchronous parser with the Rust grammar already loaded. A web-tree-sitter `Parser` satisfies it after the
 * caller awaits `Parser.init()` and `Language.load(...)`; the engine runs synchronously, so loading stays with the caller.
 */
export interface RustParser {
  parse(source: string): RustSyntaxTree | null;
}

const emptyTree: RustSyntaxNode = {
  childForFieldName: () => null,
  children: [],
  hasError: true,
  namedChildren: [],
  startPosition: { column: 0, row: 0 },
  text: "",
  type: "source_file",
};

/** One parse result per distinct captured source text across the provider's fact queries; call `dispose()` to free WASM trees. */
export const cachedRustParser = (parser: RustParser, fallbackToEmptyTree = true): RustParser & { dispose(): void } => {
  const trees = new Map<string, { readonly tree: RustSyntaxTree | null; root?: RustSyntaxNode }>();
  return {
    dispose() {
      for (const { tree } of trees.values()) tree?.delete?.();
      trees.clear();
    },
    parse(source) {
      let entry = trees.get(source);
      if (entry === undefined) {
        entry = { tree: parser.parse(source) };
        trees.set(source, entry);
      }
      if (entry.tree === null) return fallbackToEmptyTree ? { rootNode: emptyTree } : null;
      return { rootNode: entry.root ??= cachedNode(entry.tree.rootNode) };
    },
  };
};

class CachedRustNode implements RustSyntaxNode {
  private named?: readonly RustSyntaxNode[];
  private all?: readonly RustSyntaxNode[];
  private fields?: Map<string, RustSyntaxNode | null>;
  private cachedItems?: readonly RustItem[];

  constructor(private readonly node: RustSyntaxNode) {}

  get type(): string { return this.node.type; }
  get text(): string { return this.node.text; }
  get hasError(): boolean { return this.node.hasError; }
  get startPosition(): RustSyntaxNode["startPosition"] { return this.node.startPosition; }
  get endPosition(): RustSyntaxNode["endPosition"] { return this.node.endPosition; }
  get namedChildren(): readonly RustSyntaxNode[] { return this.named ??= this.node.namedChildren.map(cachedNode); }
  get children(): readonly RustSyntaxNode[] { return this.all ??= this.node.children.map(cachedNode); }
  items(read: () => readonly RustItem[]): readonly RustItem[] { return this.cachedItems ??= read(); }

  childForFieldName(name: string): RustSyntaxNode | null {
    this.fields ??= new Map();
    if (!this.fields.has(name)) {
      const field = this.node.childForFieldName(name);
      this.fields.set(name, field === null ? null : cachedNode(field));
    }
    return this.fields.get(name)!;
  }
}

const cachedNode = (node: RustSyntaxNode): RustSyntaxNode => node instanceof CachedRustNode ? node : new CachedRustNode(node);

/** Strips line and nested block comments outside string and char literals, preserving lifetimes. */
export const withoutComments = (value: string): string => {
  const characters = value.split("");
  let quote = "";
  let rawHashes = -1;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index]!;
    if (rawHashes >= 0) {
      if (character === "\"" && value.slice(index + 1, index + 1 + rawHashes) === "#".repeat(rawHashes)) {
        index += rawHashes;
        rawHashes = -1;
      }
      continue;
    }
    if (quote !== "") {
      if (character === "\\") index += 1;
      else if (character === quote) quote = "";
      continue;
    }
    if (character === "r") {
      let cursor = index + 1;
      while (value[cursor] === "#") cursor += 1;
      if (value[cursor] === "\"") {
        rawHashes = cursor - index - 1;
        index = cursor;
        continue;
      }
    }
    if (character === "\"") { quote = "\""; continue; }
    if (character === "'") {
      if (value[index + 1] === "\\") quote = "'";
      else if (value[index + 1] !== undefined && value[index + 1] !== "'" && value[index + 2] === "'") index += 2;
      continue;
    }
    if (value.startsWith("//", index)) {
      while (index < value.length && value[index] !== "\n") characters[index++] = " ";
      index -= 1;
    } else if (value.startsWith("/*", index)) {
      let depth = 1;
      characters[index++] = " ";
      characters[index++] = " ";
      while (index < value.length && depth > 0) {
        if (value.startsWith("/*", index)) { depth += 1; characters[index++] = " "; characters[index++] = " "; }
        else if (value.startsWith("*/", index)) { depth -= 1; characters[index++] = " "; characters[index++] = " "; }
        else { if (value[index] !== "\n") characters[index] = " "; index += 1; }
      }
      index -= 1;
    }
  }
  return characters.join("");
};

/** Splits comma-separated attribute arguments at bracket depth 0, respecting string and char literals. */
export const splitTopLevel = (value: string): string[] => {
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let rawHashes = 0;
  let start = 0;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index]!;
    if (quote === "raw") {
      if (character === "\"" && value.slice(index + 1, index + 1 + rawHashes) === "#".repeat(rawHashes)) {
        index += rawHashes;
        quote = "";
      }
      continue;
    }
    if (quote === "\"" || quote === "'") {
      if (character === "\\") index += 1;
      else if (character === quote) quote = "";
      continue;
    }
    if (character === "\"") quote = "\"";
    else if (character === "'") {
      if (value[index + 1] === "\\") quote = "'";
      else if (value[index + 1] !== undefined && value[index + 1] !== "'" && value[index + 2] === "'") index += 2;
    } else if (character === "r") {
      let cursor = index + 1;
      while (value[cursor] === "#") cursor += 1;
      if (value[cursor] === "\"") { rawHashes = cursor - index - 1; quote = "raw"; index = cursor; }
    } else if (character === "(" || character === "[" || character === "{") depth += 1;
    else if (character === ")" || character === "]" || character === "}") depth -= 1;
    else if (character === "," && depth === 0) { parts.push(value.slice(start, index).trim()); start = index + 1; }
  }
  if (value.slice(start).trim() !== "") parts.push(value.slice(start).trim());
  return parts;
};

const unwrapAttribute = (attributeOrContent: string): string => {
  const outer = /^#!?\s*\[([\s\S]*)\]$/u.exec(attributeOrContent.trim());
  return outer === null ? attributeOrContent : outer[1]!;
};

/** Accepts either full `#[...]` / `#![...]` attribute text or inner attribute content. */
export const attrPath = (attributeOrContent: string): string =>
  withoutComments(unwrapAttribute(attributeOrContent))
    .match(/^\s*([\w:]+(?:\s*::\s*[\w:]+)*)/u)?.[1]
    ?.replace(/\s/gu, "") ?? "";

const hasPositiveTestPredicate = (term: string): boolean => {
  const trimmed = term.trim();
  if (trimmed === "test") return true;
  const group = /^(?:all|any)\s*\((.*)\)$/su.exec(trimmed);
  return group !== null && splitTopLevel(group[1]!).some(hasPositiveTestPredicate);
};

/** Canonical U6 cfg-test predicate: `cfg(test)` and `cfg(all/any(..., test, ...))`; NEVER `#[test]` or `cfg(not(test))`. */
export const isPositiveCfgTest = (attributeOrContent: string): boolean => {
  if (attrPath(attributeOrContent) !== "cfg") return false;
  const cleanContent = withoutComments(unwrapAttribute(attributeOrContent));
  const open = cleanContent.indexOf("(");
  const close = cleanContent.lastIndexOf(")");
  if (open < 0 || close <= open) return false;
  return splitTopLevel(cleanContent.slice(open + 1, close)).some(hasPositiveTestPredicate);
};

/** True for `isPositiveCfgTest` OR plain `#[test]` / `#[*::test]` (used by `itemsOf` and `prodLineCount`). */
export const isTestAttribute = (attributeOrContent: string): boolean => {
  if (isPositiveCfgTest(attributeOrContent)) return true;
  const path = attrPath(attributeOrContent);
  return path === "test" || path.endsWith("::test");
};

/** Reads one population file; the provider records recovered parse errors as file-scoped limits. */
export const parseRust = (parser: RustParser, context: QueryContext, filePath: string): RustSyntaxNode => {
  const text = context.files.text(filePath);
  if (text === undefined) throw diagnosticError(
    `Rust source ${filePath} was not captured in the snapshot.`,
    "Facts come only from the snapshot, so an uncaptured file would silently drop its modules and uses.",
    "Capture the file: select it in the capture predicate and keep it under the size limits.",
  );
  const root = parser.parse(text)?.rootNode;
  if (root === undefined) throw diagnosticError(
    `Rust source ${filePath} did not parse cleanly.`,
    "The parser did not return a syntax tree, so facts for this file are unavailable.",
    "Fix the syntax error rustc reports, or check that the injected parser has the Rust grammar loaded.",
  );
  return root;
};

/** Parses one file and releases the underlying WASM syntax tree once `read` finishes. */
export const withParsedRust = <T>(parser: RustParser, context: QueryContext, filePath: string, read: (root: RustSyntaxNode) => T): T => {
  const text = context.files.text(filePath);
  if (text === undefined) throw diagnosticError(
    `Rust source ${filePath} was not captured in the snapshot.`,
    "Facts come only from the snapshot, so an uncaptured file would silently drop its modules and uses.",
    "Capture the file: select it in the capture predicate and keep it under the size limits.",
  );
  const parsed = parser.parse(text);
  try {
    if (parsed === null || parsed === undefined) throw diagnosticError(
      `Rust source ${filePath} did not parse cleanly.`,
      "The parser did not return a syntax tree, so facts for this file are unavailable.",
      "Fix the syntax error rustc reports, or check that the injected parser has the Rust grammar loaded.",
    );
    return read(parsed.rootNode);
  } finally {
    parsed?.delete?.();
  }
};

/** Returns the 1-based line and column of a node, as TypeScript facts do. */
export const positionOf = (node: RustSyntaxNode): { readonly line: number; readonly column: number } =>
  ({ column: node.startPosition.column + 1, line: node.startPosition.row + 1 });

/** The 1-based end line and the 1-based column after the last character, when the parser reports one. */
export const endOf = (node: RustSyntaxNode): { readonly endLine?: number; readonly endColumn?: number } =>
  node.endPosition === undefined ? {} : { endColumn: node.endPosition.column + 1, endLine: node.endPosition.row + 1 };

/** The node's start, plus its end when `ends` asks for it. */
export const spanOf = (node: RustSyntaxNode, ends: boolean, start: RustSyntaxNode = node) => ({ ...positionOf(start), ...(ends ? endOf(node) : {}) });

/** An item with the text of its preceding outer attributes; `test` marks `#[cfg(test)]` and `#[test]` code. */
export interface RustItem {
  readonly node: RustSyntaxNode;
  readonly attributes: readonly string[];
  readonly outerAnchor?: RustSyntaxNode;
  readonly test: boolean;
}

const readItems = (parent: RustSyntaxNode): readonly RustItem[] => {
  const items: RustItem[] = [];
  let inherited = false;
  let attributes: string[] = [];
  let anchors: RustSyntaxNode[] = [];
  for (const node of parent.namedChildren) {
    if (node.type === "inner_attribute_item") inherited ||= isTestAttribute(node.text);
    else if (node.type === "attribute_item") { attributes.push(node.text); anchors.push(node); }
    else if (node.type === "line_comment" || node.type === "block_comment") {
      if (node.namedChildren.some(({ type }) => type === "outer_doc_comment_marker")) anchors.push(node);
    } else {
      const outerAnchor = anchors.sort((left, right) => left.startPosition.row - right.startPosition.row || left.startPosition.column - right.startPosition.column)[0];
      items.push({ attributes, node, ...(outerAnchor === undefined ? {} : { outerAnchor }), test: inherited || attributes.some(isTestAttribute) });
      attributes = [];
      anchors = [];
    }
  }
  return items;
};

/**
 * Lists the items under `parent`, skipping comments and attributes. `test` is true when `isTestAttribute` matches
 * any outer attribute on the item or any inner attribute on the container.
 */
export const itemsOf = (parent: RustSyntaxNode): readonly RustItem[] =>
  parent instanceof CachedRustNode ? parent.items(() => readItems(parent)) : readItems(parent);
