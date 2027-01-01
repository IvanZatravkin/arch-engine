"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.itemsOf = exports.spanOf = exports.endOf = exports.positionOf = exports.withParsedRust = exports.parseRust = exports.isTestAttribute = exports.isPositiveCfgTest = exports.attrPath = exports.splitTopLevel = exports.withoutComments = exports.cachedRustParser = void 0;
/** Purpose: Describe the parser surface the Rust provider reads, so callers inject their own tree-sitter. */
const querying_1 = require("../querying");
const emptyTree = {
    childForFieldName: () => null,
    children: [],
    hasError: true,
    namedChildren: [],
    startPosition: { column: 0, row: 0 },
    text: "",
    type: "source_file",
};
/** One parse result per distinct captured source text across the provider's fact queries; call `dispose()` to free WASM trees. */
const cachedRustParser = (parser, fallbackToEmptyTree = true) => {
    const trees = new Map();
    return {
        dispose() {
            for (const { tree } of trees.values())
                tree?.delete?.();
            trees.clear();
        },
        parse(source) {
            let entry = trees.get(source);
            if (entry === undefined) {
                entry = { tree: parser.parse(source) };
                trees.set(source, entry);
            }
            if (entry.tree === null)
                return fallbackToEmptyTree ? { rootNode: emptyTree } : null;
            return { rootNode: entry.root ??= cachedNode(entry.tree.rootNode) };
        },
    };
};
exports.cachedRustParser = cachedRustParser;
class CachedRustNode {
    node;
    named;
    all;
    fields;
    cachedItems;
    constructor(node) {
        this.node = node;
    }
    get type() { return this.node.type; }
    get text() { return this.node.text; }
    get hasError() { return this.node.hasError; }
    get startPosition() { return this.node.startPosition; }
    get endPosition() { return this.node.endPosition; }
    get namedChildren() { return this.named ??= this.node.namedChildren.map(cachedNode); }
    get children() { return this.all ??= this.node.children.map(cachedNode); }
    items(read) { return this.cachedItems ??= read(); }
    childForFieldName(name) {
        this.fields ??= new Map();
        if (!this.fields.has(name)) {
            const field = this.node.childForFieldName(name);
            this.fields.set(name, field === null ? null : cachedNode(field));
        }
        return this.fields.get(name);
    }
}
const cachedNode = (node) => node instanceof CachedRustNode ? node : new CachedRustNode(node);
/** Strips line and nested block comments outside string and char literals, preserving lifetimes. */
const withoutComments = (value) => {
    const characters = value.split("");
    let quote = "";
    let rawHashes = -1;
    for (let index = 0; index < value.length; index += 1) {
        const character = value[index];
        if (rawHashes >= 0) {
            if (character === "\"" && value.slice(index + 1, index + 1 + rawHashes) === "#".repeat(rawHashes)) {
                index += rawHashes;
                rawHashes = -1;
            }
            continue;
        }
        if (quote !== "") {
            if (character === "\\")
                index += 1;
            else if (character === quote)
                quote = "";
            continue;
        }
        if (character === "r") {
            let cursor = index + 1;
            while (value[cursor] === "#")
                cursor += 1;
            if (value[cursor] === "\"") {
                rawHashes = cursor - index - 1;
                index = cursor;
                continue;
            }
        }
        if (character === "\"") {
            quote = "\"";
            continue;
        }
        if (character === "'") {
            if (value[index + 1] === "\\")
                quote = "'";
            else if (value[index + 1] !== undefined && value[index + 1] !== "'" && value[index + 2] === "'")
                index += 2;
            continue;
        }
        if (value.startsWith("//", index)) {
            while (index < value.length && value[index] !== "\n")
                characters[index++] = " ";
            index -= 1;
        }
        else if (value.startsWith("/*", index)) {
            let depth = 1;
            characters[index++] = " ";
            characters[index++] = " ";
            while (index < value.length && depth > 0) {
                if (value.startsWith("/*", index)) {
                    depth += 1;
                    characters[index++] = " ";
                    characters[index++] = " ";
                }
                else if (value.startsWith("*/", index)) {
                    depth -= 1;
                    characters[index++] = " ";
                    characters[index++] = " ";
                }
                else {
                    if (value[index] !== "\n")
                        characters[index] = " ";
                    index += 1;
                }
            }
            index -= 1;
        }
    }
    return characters.join("");
};
exports.withoutComments = withoutComments;
/** Splits comma-separated attribute arguments at bracket depth 0, respecting string and char literals. */
const splitTopLevel = (value) => {
    const parts = [];
    let depth = 0;
    let quote = "";
    let rawHashes = 0;
    let start = 0;
    for (let index = 0; index < value.length; index += 1) {
        const character = value[index];
        if (quote === "raw") {
            if (character === "\"" && value.slice(index + 1, index + 1 + rawHashes) === "#".repeat(rawHashes)) {
                index += rawHashes;
                quote = "";
            }
            continue;
        }
        if (quote === "\"" || quote === "'") {
            if (character === "\\")
                index += 1;
            else if (character === quote)
                quote = "";
            continue;
        }
        if (character === "\"")
            quote = "\"";
        else if (character === "'") {
            if (value[index + 1] === "\\")
                quote = "'";
            else if (value[index + 1] !== undefined && value[index + 1] !== "'" && value[index + 2] === "'")
                index += 2;
        }
        else if (character === "r") {
            let cursor = index + 1;
            while (value[cursor] === "#")
                cursor += 1;
            if (value[cursor] === "\"") {
                rawHashes = cursor - index - 1;
                quote = "raw";
                index = cursor;
            }
        }
        else if (character === "(" || character === "[" || character === "{")
            depth += 1;
        else if (character === ")" || character === "]" || character === "}")
            depth -= 1;
        else if (character === "," && depth === 0) {
            parts.push(value.slice(start, index).trim());
            start = index + 1;
        }
    }
    if (value.slice(start).trim() !== "")
        parts.push(value.slice(start).trim());
    return parts;
};
exports.splitTopLevel = splitTopLevel;
const unwrapAttribute = (attributeOrContent) => {
    const outer = /^#!?\s*\[([\s\S]*)\]$/u.exec(attributeOrContent.trim());
    return outer === null ? attributeOrContent : outer[1];
};
/** Accepts either full `#[...]` / `#![...]` attribute text or inner attribute content. */
const attrPath = (attributeOrContent) => (0, exports.withoutComments)(unwrapAttribute(attributeOrContent))
    .match(/^\s*([\w:]+(?:\s*::\s*[\w:]+)*)/u)?.[1]
    ?.replace(/\s/gu, "") ?? "";
exports.attrPath = attrPath;
const hasPositiveTestPredicate = (term) => {
    const trimmed = term.trim();
    if (trimmed === "test")
        return true;
    const group = /^(?:all|any)\s*\((.*)\)$/su.exec(trimmed);
    return group !== null && (0, exports.splitTopLevel)(group[1]).some(hasPositiveTestPredicate);
};
/** Canonical U6 cfg-test predicate: `cfg(test)` and `cfg(all/any(..., test, ...))`; NEVER `#[test]` or `cfg(not(test))`. */
const isPositiveCfgTest = (attributeOrContent) => {
    if ((0, exports.attrPath)(attributeOrContent) !== "cfg")
        return false;
    const cleanContent = (0, exports.withoutComments)(unwrapAttribute(attributeOrContent));
    const open = cleanContent.indexOf("(");
    const close = cleanContent.lastIndexOf(")");
    if (open < 0 || close <= open)
        return false;
    return (0, exports.splitTopLevel)(cleanContent.slice(open + 1, close)).some(hasPositiveTestPredicate);
};
exports.isPositiveCfgTest = isPositiveCfgTest;
/** True for `isPositiveCfgTest` OR plain `#[test]` / `#[*::test]` (used by `itemsOf` and `prodLineCount`). */
const isTestAttribute = (attributeOrContent) => {
    if ((0, exports.isPositiveCfgTest)(attributeOrContent))
        return true;
    const path = (0, exports.attrPath)(attributeOrContent);
    return path === "test" || path.endsWith("::test");
};
exports.isTestAttribute = isTestAttribute;
/** Reads one population file; the provider records recovered parse errors as file-scoped limits. */
const parseRust = (parser, context, filePath) => {
    const text = context.files.text(filePath);
    if (text === undefined)
        throw (0, querying_1.diagnosticError)(`Rust source ${filePath} was not captured in the snapshot.`, "Facts come only from the snapshot, so an uncaptured file would silently drop its modules and uses.", "Capture the file: select it in the capture predicate and keep it under the size limits.");
    const root = parser.parse(text)?.rootNode;
    if (root === undefined)
        throw (0, querying_1.diagnosticError)(`Rust source ${filePath} did not parse cleanly.`, "The parser did not return a syntax tree, so facts for this file are unavailable.", "Fix the syntax error rustc reports, or check that the injected parser has the Rust grammar loaded.");
    return root;
};
exports.parseRust = parseRust;
/** Parses one file and releases the underlying WASM syntax tree once `read` finishes. */
const withParsedRust = (parser, context, filePath, read) => {
    const text = context.files.text(filePath);
    if (text === undefined)
        throw (0, querying_1.diagnosticError)(`Rust source ${filePath} was not captured in the snapshot.`, "Facts come only from the snapshot, so an uncaptured file would silently drop its modules and uses.", "Capture the file: select it in the capture predicate and keep it under the size limits.");
    const parsed = parser.parse(text);
    try {
        if (parsed === null || parsed === undefined)
            throw (0, querying_1.diagnosticError)(`Rust source ${filePath} did not parse cleanly.`, "The parser did not return a syntax tree, so facts for this file are unavailable.", "Fix the syntax error rustc reports, or check that the injected parser has the Rust grammar loaded.");
        return read(parsed.rootNode);
    }
    finally {
        parsed?.delete?.();
    }
};
exports.withParsedRust = withParsedRust;
/** Returns the 1-based line and column of a node, as TypeScript facts do. */
const positionOf = (node) => ({ column: node.startPosition.column + 1, line: node.startPosition.row + 1 });
exports.positionOf = positionOf;
/** The 1-based end line and the 1-based column after the last character, when the parser reports one. */
const endOf = (node) => node.endPosition === undefined ? {} : { endColumn: node.endPosition.column + 1, endLine: node.endPosition.row + 1 };
exports.endOf = endOf;
/** The node's start, plus its end when `ends` asks for it. */
const spanOf = (node, ends, start = node) => ({ ...(0, exports.positionOf)(start), ...(ends ? (0, exports.endOf)(node) : {}) });
exports.spanOf = spanOf;
const readItems = (parent) => {
    const items = [];
    let inherited = false;
    let attributes = [];
    let anchors = [];
    for (const node of parent.namedChildren) {
        if (node.type === "inner_attribute_item")
            inherited ||= (0, exports.isTestAttribute)(node.text);
        else if (node.type === "attribute_item") {
            attributes.push(node.text);
            anchors.push(node);
        }
        else if (node.type === "line_comment" || node.type === "block_comment") {
            if (node.namedChildren.some(({ type }) => type === "outer_doc_comment_marker"))
                anchors.push(node);
        }
        else {
            const outerAnchor = anchors.sort((left, right) => left.startPosition.row - right.startPosition.row || left.startPosition.column - right.startPosition.column)[0];
            items.push({ attributes, node, ...(outerAnchor === undefined ? {} : { outerAnchor }), test: inherited || attributes.some(exports.isTestAttribute) });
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
const itemsOf = (parent) => parent instanceof CachedRustNode ? parent.items(() => readItems(parent)) : readItems(parent);
exports.itemsOf = itemsOf;
