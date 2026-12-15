"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.collectInitializerTree = exports.classifyExpr = void 0;
const signatures_1 = require("./signatures");
const support_1 = require("./support");
const LITERAL_NODES = new Set([
    "integer_literal", "float_literal", "string_literal", "raw_string_literal",
    "char_literal", "boolean_literal", "byte_string_literal", "raw_byte_string_literal",
    "c_string_literal", "raw_c_string_literal", "unit_expression",
]);
const PATH_NODES = new Set(["identifier", "scoped_identifier", "self", "super", "crate"]);
const unwrapReference = (expr) => {
    let current = expr;
    while (current.type === "reference_expression") {
        const inner = current.childForFieldName("value");
        if (inner === null)
            break;
        current = inner;
    }
    return current;
};
/** Classifies an initializer expression for `const` and `static` declarations. */
const classifyExpr = (expr) => {
    const node = unwrapReference(expr);
    if (node.type === "struct_expression") {
        const name = node.childForFieldName("name");
        return { containerNode: node, initializerKind: "struct", ...(name === null ? {} : { initializerType: (0, support_1.calleeName)(name) }) };
    }
    if (node.type === "array_expression")
        return { containerNode: node, initializerKind: "array" };
    if (node.type === "tuple_expression")
        return { containerNode: node, initializerKind: "tuple" };
    if (node.type === "call_expression" || node.type === "method_call_expression")
        return { initializerKind: "call" };
    if (node.type === "macro_invocation")
        return { initializerKind: "macro" };
    if (["block", "async_block", "const_block", "unsafe_block"].includes(node.type))
        return { initializerKind: "block" };
    if (node.type === "closure_expression")
        return { initializerKind: "other" };
    if (LITERAL_NODES.has(node.type))
        return { initializerKind: "literal" };
    if (node.type === "unary_expression" && node.children[0]?.type === "-" &&
        (node.namedChildren[0]?.type === "integer_literal" || node.namedChildren[0]?.type === "float_literal")) {
        return { initializerKind: "literal" };
    }
    if (PATH_NODES.has(node.type))
        return { initializerKind: "path", valuePath: (0, support_1.calleeName)(node) };
    return { initializerKind: "other" };
};
exports.classifyExpr = classifyExpr;
/** Recursively emits `site:initializer` nodes for struct, array, and tuple initializers. */
const collectInitializerTree = (containerNode, parentSiteIdentity, decl, frame, filePath, sites) => {
    const emit = (spanNode, exprNode, extra) => {
        const info = (0, exports.classifyExpr)(exprNode);
        const span = (0, support_1.spanOf)(spanNode, filePath);
        sites.push({
            ...span, enclosingFunction: frame.functionName ?? "<module>",
            ...(extra.fieldName === undefined ? {} : { fieldName: extra.fieldName }),
            inCfgTest: decl.inCfgTest, ...(extra.index === undefined ? {} : { index: extra.index }),
            initializerKind: info.initializerKind,
            ...(info.initializerType === undefined ? {} : { initializerType: info.initializerType }),
            kind: "initializer", modulePath: frame.modulePath.join("::"),
            ownerIdentity: decl.identity, ownerQualifiedName: decl.qualifiedName,
            ...(parentSiteIdentity === undefined ? {} : { parentSiteIdentity }),
            text: (0, signatures_1.normalizeFragment)(exprNode.text),
            ...(info.valuePath === undefined ? {} : { valuePath: info.valuePath }),
        });
        if (info.containerNode !== undefined) {
            const nextParent = `${filePath}#${span.line}:${span.column}:${span.endLine}:${span.endColumn}`;
            (0, exports.collectInitializerTree)(info.containerNode, nextParent, decl, frame, filePath, sites);
        }
    };
    if (containerNode.type === "struct_expression") {
        const body = containerNode.childForFieldName("body");
        if (body === null)
            return;
        for (const child of (0, support_1.namedParts)(body)) {
            if (child.type === "field_initializer") {
                const fieldNode = child.childForFieldName("field");
                const valNode = child.childForFieldName("value");
                if (fieldNode !== null && valNode !== null)
                    emit(child, valNode, { fieldName: fieldNode.text });
            }
            else if (child.type === "shorthand_field_initializer") {
                const ident = (0, support_1.namedParts)(child)[0];
                if (ident !== undefined)
                    emit(child, ident, { fieldName: ident.text });
            }
            else if (child.type === "base_field_initializer") {
                const valNode = (0, support_1.namedParts)(child)[0];
                if (valNode !== undefined)
                    emit(child, valNode, { fieldName: ".." });
            }
        }
        return;
    }
    if (containerNode.type === "array_expression" || containerNode.type === "tuple_expression") {
        const lengthNode = containerNode.type === "array_expression" ? containerNode.childForFieldName("length") : null;
        const elements = (0, support_1.namedParts)(containerNode);
        if (lengthNode !== null) {
            const first = elements[0];
            if (first !== undefined && (first.startPosition.row !== lengthNode.startPosition.row || first.startPosition.column !== lengthNode.startPosition.column)) {
                emit(first, first, { index: 0 });
            }
            return;
        }
        for (let index = 0; index < elements.length; index += 1)
            emit(elements[index], elements[index], { index });
    }
};
exports.collectInitializerTree = collectInitializerTree;
