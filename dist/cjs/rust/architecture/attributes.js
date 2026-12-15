"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseAttributes = exports.mergeDocInfo = exports.collectDocInfo = exports.isInnerDocNode = exports.isOuterDocNode = exports.rustString = exports.attrStringValue = exports.attrContent = exports.isPositiveCfgTest = exports.attrPath = void 0;
/** Purpose: Parse Rust attributes and doc markers without interpreting macro token trees. */
const syntax_1 = require("../syntax");
Object.defineProperty(exports, "attrPath", { enumerable: true, get: function () { return syntax_1.attrPath; } });
Object.defineProperty(exports, "isPositiveCfgTest", { enumerable: true, get: function () { return syntax_1.isPositiveCfgTest; } });
const support_1 = require("./support");
const attributeNode = (node) => node.namedChildren.find(({ type }) => type === "attribute") ?? node.namedChildren[0];
const attrContent = (node) => attributeNode(node)?.text ?? "";
exports.attrContent = attrContent;
const attrStringValue = (node) => {
    const value = attributeNode(node)?.childForFieldName("value");
    return value === null || value === undefined ? undefined : (0, exports.rustString)(value.text);
};
exports.attrStringValue = attrStringValue;
const rustString = (input) => {
    const raw = /^r(#{0,})"([\s\S]*)"\1$/u.exec(input);
    if (raw !== null)
        return raw[2];
    const cooked = /^"([\s\S]*)"$/u.exec(input);
    if (cooked === null)
        return undefined;
    let output = "";
    const body = cooked[1];
    for (let index = 0; index < body.length; index += 1) {
        const character = body[index];
        if (character !== "\\") {
            output += character;
            continue;
        }
        const escaped = body[++index];
        if (escaped === undefined)
            return undefined;
        if (escaped === "\n") {
            while (/\s/u.test(body[index + 1] ?? ""))
                index += 1;
            continue;
        }
        const simple = { "0": "\0", "\\": "\\", "\"": "\"", "'": "'", n: "\n", r: "\r", t: "\t" };
        if (simple[escaped] !== undefined) {
            output += simple[escaped];
            continue;
        }
        if (escaped === "x") {
            const hex = body.slice(index + 1, index + 3);
            if (!/^[\da-f]{2}$/iu.test(hex) || Number.parseInt(hex, 16) > 0x7f)
                return undefined;
            output += String.fromCharCode(Number.parseInt(hex, 16));
            index += 2;
            continue;
        }
        if (escaped === "u" && body[index + 1] === "{") {
            const end = body.indexOf("}", index + 2);
            if (end < 0)
                return undefined;
            const hex = body.slice(index + 2, end).replace(/[\s_]/gu, "");
            const point = Number.parseInt(hex, 16);
            if (!/^[\da-f]+$/iu.test(hex) || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff))
                return undefined;
            output += String.fromCodePoint(point);
            index = end;
            continue;
        }
        return undefined;
    }
    return output;
};
exports.rustString = rustString;
const attributeArguments = (content) => {
    const open = content.indexOf("(");
    const close = content.lastIndexOf(")");
    return open < 0 || close < open ? undefined : content.slice(open + 1, close);
};
const hasCommentMarker = (node, markerType) => (node.type === "line_comment" || node.type === "block_comment") &&
    node.namedChildren.some(({ type }) => type === markerType);
const isOuterDocNode = (node) => hasCommentMarker(node, "outer_doc_comment_marker");
exports.isOuterDocNode = isOuterDocNode;
const isInnerDocNode = (node) => hasCommentMarker(node, "inner_doc_comment_marker");
exports.isInnerDocNode = isInnerDocNode;
const docAttributeStatus = (node) => {
    const attr = attributeNode(node);
    if (attr === undefined || (0, syntax_1.attrPath)(attr.text) !== "doc")
        return { docHidden: false, hasDoc: false };
    if (attr.childForFieldName("value") !== null)
        return { docHidden: false, hasDoc: true };
    const tokenTree = attr.namedChildren.find(({ type }) => type === "token_tree");
    const args = tokenTree === undefined ? undefined : attributeArguments((0, syntax_1.withoutComments)(tokenTree.text));
    const docHidden = args !== undefined && (0, syntax_1.splitTopLevel)(args).some((term) => term === "hidden");
    return { docHidden, hasDoc: false };
};
const collectDocInfo = (nodes, mode) => {
    let hasDoc = false;
    let docHidden = false;
    const expectedAttr = mode === "outer" ? "attribute_item" : "inner_attribute_item";
    for (const node of nodes) {
        if (mode === "outer" ? (0, exports.isOuterDocNode)(node) : (0, exports.isInnerDocNode)(node)) {
            hasDoc = true;
        }
        else if (node.type === expectedAttr) {
            const status = docAttributeStatus(node);
            hasDoc ||= status.hasDoc;
            docHidden ||= status.docHidden;
        }
    }
    return { hasDoc, ...(docHidden ? { docHidden: true } : {}) };
};
exports.collectDocInfo = collectDocInfo;
const mergeDocInfo = (first, second) => ({
    hasDoc: first.hasDoc || second.hasDoc,
    ...(first.docHidden === true || second.docHidden === true ? { docHidden: true } : {}),
});
exports.mergeDocInfo = mergeDocInfo;
const lintAttributeKinds = {
    allow: "allow",
    deny: "deny",
    expect: "expect",
    forbid: "forbid",
    warn: "warn",
};
const parseAttributes = (attributes, filePath, owner, ownerIdentity, inCfgTest, sites, limits) => {
    for (const attribute of attributes) {
        const inner = attribute.type === "inner_attribute_item";
        const node = attributeNode(attribute);
        if (node === undefined)
            continue;
        const content = node.text;
        const cleanContent = (0, syntax_1.withoutComments)(content);
        const attributeKind = lintAttributeKinds[(0, syntax_1.attrPath)(content)];
        if (attributeKind !== undefined) {
            const tokenTree = node.namedChildren.find(({ type }) => type === "token_tree");
            const args = attributeArguments(cleanContent);
            if (args === undefined || tokenTree === undefined) {
                limits.push((0, support_1.familyLimit)(`Could not parse #[${attributeKind}] in ${filePath}.`, ["site:lint-attribute"]));
                continue;
            }
            const lints = (0, syntax_1.splitTopLevel)(args);
            const lintName = (entry) => (0, syntax_1.withoutComments)(entry).trim().replace(/\s*::\s*/gu, "::");
            const lintNames = lints.filter((entry) => !/^reason\s*=/u.test(entry)).map(lintName);
            const cleanTokenTree = (0, syntax_1.withoutComments)(tokenTree.text);
            let cursor = cleanTokenTree.indexOf("(") + 1;
            for (const rawLint of lints) {
                const cleanLint = (0, syntax_1.withoutComments)(rawLint).trim();
                const localOffset = cleanTokenTree.indexOf(rawLint, cursor);
                if (localOffset < 0) {
                    limits.push((0, support_1.familyLimit)(`Could not locate a lint token in #[${attributeKind}] in ${filePath}.`, ["site:lint-attribute"]));
                    continue;
                }
                cursor = localOffset + rawLint.length;
                const reasonMatch = /^reason\s*=\s*([\s\S]+)$/u.exec(cleanLint);
                if (reasonMatch !== null)
                    continue;
                const lint = lintName(rawLint);
                const lintOffset = localOffset + Math.max(0, rawLint.search(/\S/u));
                const startLines = cleanTokenTree.slice(0, lintOffset).split("\n");
                const endLines = cleanTokenTree.slice(0, lintOffset + rawLint.length).split("\n");
                const line = tokenTree.startPosition.row + startLines.length;
                const column = (startLines.length === 1 ? tokenTree.startPosition.column : 0) + startLines.at(-1).length + 1;
                const endLine = tokenTree.startPosition.row + endLines.length;
                const endColumn = (endLines.length === 1 ? tokenTree.startPosition.column : 0) + endLines.at(-1).length + 1;
                const lintSpan = { column, endColumn, endLine, filePath, line };
                const reasonSegment = lints.find((entry) => /^reason\s*=/u.test((0, syntax_1.withoutComments)(entry).trim()));
                let reason;
                if (reasonSegment !== undefined) {
                    const value = (0, syntax_1.withoutComments)(reasonSegment).slice((0, syntax_1.withoutComments)(reasonSegment).indexOf("=") + 1).trim();
                    reason = (0, exports.rustString)(value);
                    if (reason === undefined)
                        limits.push((0, support_1.familyLimit)(`Unsupported reason string in #[${attributeKind}] in ${filePath}.`, ["site:lint-attribute"]));
                }
                sites.push({ ...lintSpan, attributeKind, attributeSpan: (0, support_1.spanOf)(attribute, filePath), inCfgTest, inner,
                    kind: "lint-attribute", lintName: lint, lintNames,
                    ...(owner === undefined ? {} : { ownerQualifiedName: owner }),
                    ...(ownerIdentity === undefined ? {} : { ownerIdentity }),
                    ...(reason === undefined ? {} : { reason }) });
            }
        }
    }
};
exports.parseAttributes = parseAttributes;
