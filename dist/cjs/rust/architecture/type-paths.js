"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.collectHostTypePaths = exports.collectTypeParams = exports.childInTypeSubtree = void 0;
const signatures_1 = require("./signatures");
const support_1 = require("./support");
const EXCLUDED_TYPE_NODES = new Set([
    "primitive_type", "unit_type", "never_type", "lifetime",
    "macro_invocation", "line_comment", "block_comment", "token_tree",
]);
const TYPE_SUBTREE_NODES = new Set([
    "type_arguments", "where_clause", "type_parameters",
    "scoped_type_identifier", "generic_type", "generic_type_with_turbofish",
]);
const sameField = (parent, field, child) => {
    const target = parent.childForFieldName(field);
    return target !== null &&
        target.startPosition.row === child.startPosition.row &&
        target.startPosition.column === child.startPosition.column &&
        target.endPosition?.row === child.endPosition?.row &&
        target.endPosition?.column === child.endPosition?.column;
};
/** Determines whether descending into `child` enters a type subtree (or exits back into an expression). */
const childInTypeSubtree = (parent, child, inTypeSubtree) => {
    if (inTypeSubtree) {
        if (parent.type === "array_type" && sameField(parent, "length", child))
            return false;
        if (child.type === "block" || child.type === "const_block")
            return false;
        return true;
    }
    if (TYPE_SUBTREE_NODES.has(child.type))
        return true;
    if (parent.type === "struct_expression")
        return sameField(parent, "name", child);
    if (parent.type === "struct_pattern" || parent.type === "tuple_struct_pattern")
        return sameField(parent, "type", child);
    if (["parameter", "let_declaration", "type_cast_expression", "type_item", "const_item", "static_item", "const_parameter", "field_declaration"].includes(parent.type)) {
        return sameField(parent, "type", child);
    }
    if (parent.type === "function_item" || parent.type === "function_signature_item" || parent.type === "closure_expression") {
        return sameField(parent, "return_type", child);
    }
    if (parent.type === "impl_item")
        return sameField(parent, "trait", child) || sameField(parent, "type", child);
    if (parent.type === "trait_item" || parent.type === "associated_type")
        return sameField(parent, "bounds", child);
    if (parent.type === "ordered_field_declaration_list") {
        return !["attribute_item", "visibility_modifier", "line_comment", "block_comment"].includes(child.type);
    }
    return false;
};
exports.childInTypeSubtree = childInTypeSubtree;
/** Collects generic type-parameter names declared on an item or `for_lifetimes` clause. */
const collectTypeParams = (node) => {
    const params = new Set();
    const addFromList = (list) => {
        if (list === null)
            return;
        for (const child of list.namedChildren) {
            if (child.type === "type_parameter") {
                const name = child.childForFieldName("name")?.text ?? child.namedChildren.find(({ type }) => type === "type_identifier")?.text;
                if (name !== undefined)
                    params.add(name);
            }
        }
    };
    addFromList(node.childForFieldName("type_parameters"));
    for (const child of node.namedChildren) {
        if (child.type === "for_lifetimes")
            addFromList(child);
    }
    return params;
};
exports.collectTypeParams = collectTypeParams;
const emitTypeSite = (node, text, isTypeParameter, typeContext, frame, filePath, sites) => {
    const written = (0, signatures_1.normalizeFragment)(node.text);
    sites.push({
        ...(0, support_1.spanOf)(node, filePath),
        enclosingFunction: frame.functionName ?? "<module>",
        inCfgTest: frame.inCfgTest,
        isTypeParameter,
        kind: "type-reference",
        modulePath: frame.modulePath.join("::"),
        ...(frame.ownerIdentity === undefined ? {} : { ownerIdentity: frame.ownerIdentity }),
        ...(frame.owner === undefined ? {} : { ownerQualifiedName: frame.owner }),
        text,
        typeContext,
        ...(written !== text ? { writtenType: written } : {}),
    });
};
const visitTypeNode = (node, typeContext, frame, filePath, sites) => {
    if (node === null || node === undefined || EXCLUDED_TYPE_NODES.has(node.type))
        return;
    const recurse = (target) => visitTypeNode(target, typeContext, frame, filePath, sites);
    const recursePathSegments = (path) => {
        if (path === null)
            return;
        if (path.type === "bracketed_type" || path.type === "generic_type" || path.type === "generic_type_with_turbofish")
            recurse(path);
        else if (path.type === "scoped_type_identifier" || path.type === "scoped_identifier")
            recursePathSegments(path.childForFieldName("path"));
    };
    if (node.type === "type_identifier" || node.type === "identifier") {
        const isParam = node.type === "type_identifier" && node.text !== "Self" && frame.typeParams.has(node.text);
        emitTypeSite(node, node.text, isParam, typeContext, frame, filePath, sites);
        return;
    }
    if (node.type === "scoped_type_identifier" || node.type === "scoped_identifier") {
        emitTypeSite(node, (0, support_1.calleeName)(node), false, typeContext, frame, filePath, sites);
        recursePathSegments(node.childForFieldName("path"));
        return;
    }
    if (node.type === "generic_type" || node.type === "generic_type_with_turbofish") {
        emitTypeSite(node, (0, support_1.calleeName)(node), false, typeContext, frame, filePath, sites);
        const base = node.childForFieldName("type");
        if (base !== null && (base.type === "scoped_type_identifier" || base.type === "scoped_identifier")) {
            recursePathSegments(base.childForFieldName("path"));
        }
        recurse(node.childForFieldName("type_arguments"));
        return;
    }
    if (node.type === "bracketed_type") {
        for (const child of (0, support_1.namedParts)(node)) {
            if (child.type === "qualified_type") {
                recurse(child.childForFieldName("type"));
                recurse(child.childForFieldName("alias"));
            }
            else
                recurse(child);
        }
        return;
    }
    if (node.type === "qualified_type") {
        recurse(node.childForFieldName("type"));
        recurse(node.childForFieldName("alias"));
        return;
    }
    if (node.type === "array_type") {
        recurse(node.childForFieldName("element"));
        return;
    }
    if (node.type === "reference_type" || node.type === "pointer_type" || node.type === "higher_ranked_trait_bound") {
        recurse(node.childForFieldName("type"));
        return;
    }
    if (node.type === "abstract_type" || node.type === "dynamic_type") {
        recurse(node.childForFieldName("trait"));
        return;
    }
    if (node.type === "type_binding") {
        recurse(node.childForFieldName("type"));
        return;
    }
    if (node.type === "function_type") {
        recurse(node.childForFieldName("trait"));
        const params = node.childForFieldName("parameters");
        if (params !== null)
            for (const child of (0, support_1.namedParts)(params))
                recurse(child.type === "parameter" ? child.childForFieldName("type") : child);
        recurse(node.childForFieldName("return_type"));
        return;
    }
    if (["tuple_type", "parenthesized_type", "bounded_type", "trait_bounds", "type_arguments", "removed_trait_bound"].includes(node.type)) {
        for (const child of (0, support_1.namedParts)(node))
            recurse(child);
    }
};
const visitBoundsAndWhere = (node, frame, filePath, sites) => {
    const typeParams = node.childForFieldName("type_parameters");
    if (typeParams !== null) {
        for (const child of (0, support_1.namedParts)(typeParams)) {
            if (child.type === "type_parameter") {
                visitTypeNode(child.childForFieldName("bounds"), "bound", frame, filePath, sites);
                visitTypeNode(child.childForFieldName("default_type"), "bound", frame, filePath, sites);
            }
            else if (child.type === "const_parameter") {
                visitTypeNode(child.childForFieldName("type"), "bound", frame, filePath, sites);
            }
        }
    }
    const whereClause = node.namedChildren.find(({ type }) => type === "where_clause");
    if (whereClause !== undefined) {
        for (const pred of (0, support_1.namedParts)(whereClause)) {
            if (pred.type === "where_predicate") {
                visitTypeNode(pred.childForFieldName("left"), "bound", frame, filePath, sites);
                visitTypeNode(pred.childForFieldName("bounds"), "bound", frame, filePath, sites);
            }
        }
    }
};
/** Collects `site:type-reference` facts from a host AST node (not called when already inside a type subtree). */
const collectHostTypePaths = (node, frame, filePath, sites) => {
    switch (node.type) {
        case "function_item":
        case "function_signature_item":
            visitBoundsAndWhere(node, frame, filePath, sites);
            visitTypeNode(node.childForFieldName("return_type"), "signature", frame, filePath, sites);
            return;
        case "closure_expression":
            visitTypeNode(node.childForFieldName("return_type"), "signature", frame, filePath, sites);
            return;
        case "parameter":
            visitTypeNode(node.childForFieldName("type"), "signature", frame, filePath, sites);
            return;
        case "field_declaration":
            visitTypeNode(node.childForFieldName("type"), "field", frame, filePath, sites);
            return;
        case "ordered_field_declaration_list":
            for (const child of (0, support_1.namedParts)(node)) {
                if (child.type !== "attribute_item" && child.type !== "visibility_modifier")
                    visitTypeNode(child, "field", frame, filePath, sites);
            }
            return;
        case "struct_item":
        case "union_item":
        case "enum_item":
            visitBoundsAndWhere(node, frame, filePath, sites);
            return;
        case "type_item":
            visitBoundsAndWhere(node, frame, filePath, sites);
            visitTypeNode(node.childForFieldName("type"), "alias", frame, filePath, sites);
            return;
        case "const_item":
        case "static_item":
            visitTypeNode(node.childForFieldName("type"), node.type === "const_item" ? "const" : "static", frame, filePath, sites);
            return;
        case "let_declaration":
            visitTypeNode(node.childForFieldName("type"), "local", frame, filePath, sites);
            return;
        case "type_cast_expression":
            visitTypeNode(node.childForFieldName("type"), "cast", frame, filePath, sites);
            return;
        case "impl_item":
            visitBoundsAndWhere(node, frame, filePath, sites);
            visitTypeNode(node.childForFieldName("trait"), "impl", frame, filePath, sites);
            visitTypeNode(node.childForFieldName("type"), "impl", frame, filePath, sites);
            return;
        case "trait_item":
            visitBoundsAndWhere(node, frame, filePath, sites);
            visitTypeNode(node.childForFieldName("bounds"), "trait", frame, filePath, sites);
            return;
        case "associated_type":
            visitBoundsAndWhere(node, frame, filePath, sites);
            visitTypeNode(node.childForFieldName("bounds"), "bound", frame, filePath, sites);
            return;
        case "generic_function":
            visitTypeNode(node.childForFieldName("type_arguments"), "turbofish", frame, filePath, sites);
            return;
        case "scoped_identifier": {
            const path = node.childForFieldName("path");
            if (path !== null && (path.type === "generic_type" || path.type === "generic_type_with_turbofish")) {
                visitTypeNode(path, "turbofish", frame, filePath, sites);
            }
            return;
        }
        case "struct_expression":
            visitTypeNode(node.childForFieldName("name"), "struct-expr", frame, filePath, sites);
            return;
        case "struct_pattern":
        case "tuple_struct_pattern":
            visitTypeNode(node.childForFieldName("type"), "pattern", frame, filePath, sites);
            return;
        default:
            return;
    }
};
exports.collectHostTypePaths = collectHostTypePaths;
