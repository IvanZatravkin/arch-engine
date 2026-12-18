"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.declarationIdentity = exports.hasUnsafeModifier = exports.familyLimit = exports.visibilityOf = exports.visibilityFromModifier = exports.isNamedFunction = exports.ownName = exports.receiverName = exports.calleeName = exports.namedParts = exports.spanOf = exports.expressionMacro = exports.sameNode = exports.allFamilies = void 0;
/** Purpose: Collect lexical Rust call, unsafe, lint, type-path, member, initializer and ignored-test facts from captured syntax trees. */
const syntax_1 = require("../syntax");
exports.allFamilies = [
    "site:call", "site:unsafe", "site:lint-attribute", "site:ignored-test",
    "site:type-reference", "site:initializer", "member", "rust:architecture",
];
const sameNode = (left, right) => left === right ||
    (left.endPosition !== undefined && right.endPosition !== undefined &&
        left.startPosition.row === right.startPosition.row && left.startPosition.column === right.startPosition.column &&
        left.endPosition.row === right.endPosition.row && left.endPosition.column === right.endPosition.column);
exports.sameNode = sameNode;
const expressionContainers = new Set([
    "array_expression", "assignment_expression", "async_block", "await_expression", "binary_expression", "block",
    "break_expression", "call_expression", "const_block", "continue_expression", "field_expression",
    "if_expression", "index_expression", "loop_expression", "match_expression", "method_call_expression",
    "parenthesized_expression", "range_expression", "reference_expression", "return_expression", "try_expression",
    "tuple_expression", "unary_expression", "unsafe_block", "while_expression", "yield_expression", "compound_assignment_expr", "let_chain",
]);
const expressionMacro = (node, parent, grandparent) => {
    if (parent?.type === "expression_statement") {
        return ["async_block", "block", "const_block", "unsafe_block"].includes(grandparent?.type ?? "") &&
            (0, exports.sameNode)(parent.namedChildren[0] ?? node, node);
    }
    if (parent?.type === "arguments" || parent?.type === "base_field_initializer")
        return true;
    if (parent?.type === "closure_expression") {
        const body = parent.childForFieldName("body");
        return body !== null && (0, exports.sameNode)(body, node);
    }
    if (parent !== undefined) {
        const valueFields = {
            array_type: ["length"], const_item: ["value"], enum_variant: ["value"], field_initializer: ["value"],
            for_expression: ["value"], let_condition: ["value"], let_declaration: ["value"], match_arm: ["value"],
            match_pattern: ["condition"], static_item: ["value"], type_cast_expression: ["value"],
        };
        const fields = valueFields[parent.type];
        if (fields !== undefined)
            return fields.some((field) => {
                const value = parent.childForFieldName(field);
                return value !== null && (0, exports.sameNode)(value, node);
            });
    }
    return parent !== undefined && expressionContainers.has(parent.type);
};
exports.expressionMacro = expressionMacro;
const spanOf = (node, filePath, start = node) => ({
    column: start.startPosition.column + 1,
    endColumn: (node.endPosition?.column ?? node.startPosition.column) + 1,
    endLine: (node.endPosition?.row ?? node.startPosition.row) + 1,
    filePath,
    line: start.startPosition.row + 1,
});
exports.spanOf = spanOf;
const namedParts = (node) => node.namedChildren.filter(({ type }) => type !== "line_comment" && type !== "block_comment");
exports.namedParts = namedParts;
const calleeName = (node) => {
    if (node.type === "generic_function" || node.type === "generic_type" || node.type === "generic_type_with_turbofish") {
        return (0, exports.calleeName)((0, exports.namedParts)(node)[0] ?? node);
    }
    if (node.type === "parenthesized_expression")
        return (0, exports.calleeName)((0, exports.namedParts)(node)[0] ?? node);
    if (node.type === "field_expression") {
        const [base, ...members] = (0, exports.namedParts)(node);
        const member = members.at(-1);
        if (base === undefined || member === undefined)
            return "<expr>";
        const receiver = (0, exports.receiverName)(base);
        return receiver === undefined ? member.text : `${receiver}.${member.text}`;
    }
    if (node.type === "scoped_identifier" || node.type === "scoped_type_identifier") {
        const name = node.childForFieldName("name") ?? (0, exports.namedParts)(node).at(-1);
        if (name === undefined)
            return "<expr>";
        const path = node.childForFieldName("path");
        if (path === null)
            return `${node.children[0]?.type === "::" ? "::" : ""}${(0, exports.calleeName)(name)}`;
        if (path.type === "bracketed_type") {
            const trait = (0, exports.namedParts)(path)[0]?.childForFieldName("alias");
            return `${trait === null || trait === undefined ? "::" : `${(0, exports.calleeName)(trait)}::`}${(0, exports.calleeName)(name)}`;
        }
        return `${(0, exports.calleeName)(path)}::${(0, exports.calleeName)(name)}`;
    }
    if (node.type === "bracketed_type")
        return "";
    if (node.type === "call_expression")
        return "<expr>";
    if (["identifier", "type_identifier", "primitive_type", "crate", "self", "super"].includes(node.type))
        return node.text;
    return "<expr>";
};
exports.calleeName = calleeName;
const receiverName = (node) => {
    if (node.type === "generic_function" || node.type === "generic_type")
        return (0, exports.receiverName)((0, exports.namedParts)(node)[0] ?? node);
    if (node.type === "identifier" || node.type === "self")
        return node.text;
    if (node.type === "scoped_identifier" || node.type === "scoped_type_identifier")
        return node.childForFieldName("name")?.text;
    if (node.type === "field_expression") {
        const [base, ...members] = (0, exports.namedParts)(node);
        const member = members.at(-1);
        const receiver = base === undefined ? undefined : (0, exports.receiverName)(base);
        return member === undefined ? receiver : receiver === undefined ? member.text : `${receiver}.${member.text}`;
    }
    return undefined;
};
exports.receiverName = receiverName;
const ownName = (node) => node.childForFieldName("name")?.text;
exports.ownName = ownName;
const isNamedFunction = (node) => node.type === "function_item" || node.type === "function_signature_item";
exports.isNamedFunction = isNamedFunction;
const visibilityFromModifier = (modifier) => {
    if (modifier === undefined)
        return "private";
    const clean = (0, syntax_1.withoutComments)(modifier.text).replace(/\s+/gu, " ").trim();
    if (clean === "pub")
        return "pub";
    const match = /^pub\s*\(\s*([\s\S]*?)\s*\)$/u.exec(clean);
    if (match === null)
        return "private";
    const inner = match[1].replace(/\s*::\s*/gu, "::").replace(/\s+/gu, " ").trim();
    if (inner === "crate")
        return "pub(crate)";
    if (inner === "super")
        return "pub(super)";
    if (inner === "self")
        return "pub(self)";
    return `pub(in ${inner.startsWith("in ") ? inner.slice(3).trim() : inner})`;
};
exports.visibilityFromModifier = visibilityFromModifier;
const visibilityOf = (node) => (0, exports.visibilityFromModifier)(node.namedChildren.find(({ type }) => type === "visibility_modifier"));
exports.visibilityOf = visibilityOf;
const familyLimit = (detail, families = exports.allFamilies) => ({ detail, families });
exports.familyLimit = familyLimit;
const unsafeToken = (node) => node.children.find(({ type }) => type === "unsafe") ??
    node.children.map((child) => unsafeToken(child)).find((child) => child !== undefined);
const hasUnsafeModifier = (node) => {
    if (node.type === "unsafe_block" || node.type === "impl_item" || node.type === "trait_item") {
        return node.children.find(({ type }) => type === "unsafe");
    }
    const modifier = node.namedChildren.find(({ type }) => type === "function_modifiers" || type === "impl_modifiers" || type === "trait_modifiers");
    return modifier === undefined ? undefined : unsafeToken(modifier);
};
exports.hasUnsafeModifier = hasUnsafeModifier;
const declarationIdentity = (qualifiedName, line, column) => `${qualifiedName}@${line}:${column}`;
exports.declarationIdentity = declarationIdentity;
