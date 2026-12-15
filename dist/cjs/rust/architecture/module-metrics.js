"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.computeModuleMetrics = void 0;
/** Purpose: Compute neutral module-level doc, line, and declaration-ordering metrics from Rust CSTs. */
const syntax_1 = require("../syntax");
const attributes_1 = require("./attributes");
const BODY_DEFINITION_ITEMS = new Set([
    "function_item", "struct_item", "enum_item", "union_item",
    "trait_item", "impl_item", "type_item", "const_item", "static_item",
    "macro_definition", "macro_invocation", "foreign_mod_item",
]);
const countPhysicalLines = (source) => {
    if (source === "")
        return 0;
    let newlineCount = 0;
    for (let index = 0; index < source.length; index += 1) {
        if (source[index] === "\n")
            newlineCount += 1;
    }
    return newlineCount + (source.at(-1) === "\n" ? 0 : 1);
};
const effectiveEndRow = (node) => {
    if (node.endPosition === undefined)
        return node.startPosition.row;
    return node.endPosition.column === 0 && node.endPosition.row > node.startPosition.row
        ? node.endPosition.row - 1
        : node.endPosition.row;
};
const markSpan = (rows, startRow, endRow) => {
    for (let row = startRow; row <= endRow; row += 1)
        rows.add(row);
};
const nodeKey = (node) => `${node.startPosition.row}:${node.startPosition.column}:${node.endPosition?.row ?? node.startPosition.row}:${node.endPosition?.column ?? node.startPosition.column}:${node.type}`;
const findFirstUseAfterItem = (container) => {
    if (container.namedChildren.some((node) => node.type === "inner_attribute_item" && (0, syntax_1.isTestAttribute)((0, attributes_1.attrContent)(node)))) {
        return undefined;
    }
    let seenItem = false;
    let firstLine;
    let pendingAttrs = [];
    const record = (line) => {
        if (line !== undefined && (firstLine === undefined || line < firstLine))
            firstLine = line;
    };
    for (const child of container.namedChildren) {
        if (child.type === "attribute_item") {
            pendingAttrs.push(child);
            continue;
        }
        if (child.type === "line_comment" || child.type === "block_comment" || child.type === "inner_attribute_item")
            continue;
        const isTest = pendingAttrs.some((attr) => (0, syntax_1.isTestAttribute)((0, attributes_1.attrContent)(attr)));
        pendingAttrs = [];
        if (isTest)
            continue;
        if (child.type === "mod_item") {
            const body = child.childForFieldName("body");
            if (body !== null) {
                seenItem = true;
                record(findFirstUseAfterItem(body));
            }
        }
        else if (BODY_DEFINITION_ITEMS.has(child.type)) {
            seenItem = true;
        }
        else if (child.type === "use_declaration" && seenItem) {
            record(child.startPosition.row + 1);
        }
    }
    return firstLine;
};
const computeRawProdLineCount = (root, lineCount) => {
    if (lineCount === 0)
        return 0;
    const excludedRows = new Set();
    let pendingAttrs = [];
    let pendingDocs = [];
    for (const child of root.namedChildren) {
        if (child.type === "attribute_item") {
            pendingAttrs.push(child);
        }
        else if (child.type === "line_comment" || child.type === "block_comment") {
            if ((0, attributes_1.isOuterDocNode)(child))
                pendingDocs.push(child);
        }
        else if (child.type !== "inner_attribute_item") {
            if (child.type === "mod_item" && pendingAttrs.some((attr) => (0, syntax_1.isPositiveCfgTest)((0, attributes_1.attrContent)(attr)))) {
                const startRow = Math.max(0, Math.min(child.startPosition.row, ...pendingAttrs.map((node) => node.startPosition.row), ...pendingDocs.map((node) => node.startPosition.row)));
                markSpan(excludedRows, startRow, Math.min(lineCount - 1, effectiveEndRow(child)));
            }
            pendingAttrs = [];
            pendingDocs = [];
        }
    }
    return Math.max(0, lineCount - excludedRows.size);
};
/** Computes physical line counts, production line counts, inner docs, and use-after-item metrics for a Rust file. */
const computeModuleMetrics = (root, source, options) => {
    const doc = (0, attributes_1.collectDocInfo)(root.namedChildren, "inner");
    const lineCount = countPhysicalLines(source);
    const prodTokenRows = new Set();
    const commentRows = new Set();
    const testRows = new Set();
    const walk = (node, inTest) => {
        if (node.type === "line_comment" || node.type === "block_comment") {
            if (!inTest)
                markSpan(commentRows, node.startPosition.row, effectiveEndRow(node));
            return;
        }
        if (node.children.length === 0) {
            if (!inTest && node.type !== "source_file")
                markSpan(prodTokenRows, node.startPosition.row, effectiveEndRow(node));
            return;
        }
        const containerTest = inTest || node.namedChildren.some((child) => child.type === "inner_attribute_item" && (0, syntax_1.isTestAttribute)((0, attributes_1.attrContent)(child)));
        if (node.type === "source_file" && containerTest && lineCount > 0)
            markSpan(testRows, 0, lineCount - 1);
        const testChildKeys = new Set();
        let pendingAttrs = [];
        for (const child of node.namedChildren) {
            if (child.type === "attribute_item") {
                pendingAttrs.push(child);
            }
            else if (child.type !== "line_comment" && child.type !== "block_comment") {
                if (containerTest || pendingAttrs.some((attr) => (0, syntax_1.isTestAttribute)((0, attributes_1.attrContent)(attr)))) {
                    for (const attr of pendingAttrs)
                        testChildKeys.add(nodeKey(attr));
                    testChildKeys.add(nodeKey(child));
                }
                pendingAttrs = [];
            }
        }
        for (const child of node.children) {
            const childIsTest = containerTest || testChildKeys.has(nodeKey(child));
            if (childIsTest)
                markSpan(testRows, child.startPosition.row, effectiveEndRow(child));
            walk(child, childIsTest);
        }
    };
    walk(root, false);
    let prodLineCount = 0;
    let prodCodeLineCount = 0;
    for (let row = 0; row < lineCount; row += 1) {
        const hasProdToken = prodTokenRows.has(row);
        if (hasProdToken)
            prodCodeLineCount += 1;
        if (hasProdToken || (!testRows.has(row) && !commentRows.has(row)))
            prodLineCount += 1;
    }
    const firstUseAfterItemLine = findFirstUseAfterItem(root);
    return {
        ...doc,
        hasUseAfterItem: firstUseAfterItemLine !== undefined,
        ...(firstUseAfterItemLine === undefined ? {} : { firstUseAfterItemLine }),
        lineCount,
        prodCodeLineCount,
        prodLineCount,
        ...(options?.rawProdLineCount === true ? { rawProdLineCount: computeRawProdLineCount(root, lineCount) } : {}),
    };
};
exports.computeModuleMetrics = computeModuleMetrics;
