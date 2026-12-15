"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.collectItemDeclaration = void 0;
/** Purpose: Collect Rust item declarations, struct/union/enum members, and recursive const/static initializers. */
const syntax_1 = require("../syntax");
const attributes_1 = require("./attributes");
const initializers_1 = require("./initializers");
const signatures_1 = require("./signatures");
const support_1 = require("./support");
const ITEM_DECLARATION_KINDS = {
    const_item: "const", enum_item: "enum", static_item: "static",
    struct_item: "struct", type_item: "type", union_item: "union",
};
const forEachMemberEntry = (body, parentInCfgTest, visitEntry) => {
    let pendingAttrs = [];
    let pendingDocs = [];
    let pendingVis;
    for (const child of body.namedChildren) {
        if (child.type === "attribute_item") {
            pendingAttrs.push(child);
            continue;
        }
        if (child.type === "line_comment" || child.type === "block_comment") {
            if ((0, attributes_1.isOuterDocNode)(child))
                pendingDocs.push(child);
            continue;
        }
        if (body.type === "ordered_field_declaration_list" && child.type === "visibility_modifier") {
            pendingVis = child;
            continue;
        }
        const doc = (0, attributes_1.collectDocInfo)([...pendingAttrs, ...pendingDocs], "outer");
        const inCfgTest = parentInCfgTest || pendingAttrs.some((attr) => (0, syntax_1.isPositiveCfgTest)((0, attributes_1.attrContent)(attr)));
        visitEntry(child, doc, inCfgTest, pendingVis);
        pendingAttrs = [];
        pendingDocs = [];
        pendingVis = undefined;
    }
};
const collectStructFields = (body, parentIdentity, parentQualifiedName, parentInCfgTest, filePath, members) => {
    let tupleIndex = 0;
    forEachMemberEntry(body, parentInCfgTest, (child, doc, inCfgTest, visNode) => {
        if (body.type === "field_declaration_list" && child.type === "field_declaration") {
            const name = (0, support_1.ownName)(child);
            if (name === undefined)
                return;
            const span = (0, support_1.spanOf)(child, filePath);
            const qualifiedName = `${parentQualifiedName}.${name}`;
            const typeNode = child.childForFieldName("type");
            members.push({
                ...span, ...doc, identity: (0, support_1.declarationIdentity)(qualifiedName, span.line, span.column),
                inCfgTest, kind: "field", name, parentIdentity, parentQualifiedName, qualifiedName,
                ...(typeNode === null ? {} : { typeText: (0, signatures_1.normalizeFragment)(typeNode.text) }),
                visibility: (0, support_1.visibilityOf)(child),
            });
        }
        else if (body.type === "ordered_field_declaration_list") {
            const name = String(tupleIndex);
            tupleIndex += 1;
            const span = (0, support_1.spanOf)(child, filePath, visNode ?? child);
            const qualifiedName = `${parentQualifiedName}.${name}`;
            members.push({
                ...span, ...doc, identity: (0, support_1.declarationIdentity)(qualifiedName, span.line, span.column),
                inCfgTest, kind: "field", name, parentIdentity, parentQualifiedName, qualifiedName,
                typeText: (0, signatures_1.normalizeFragment)(child.text), visibility: (0, support_1.visibilityFromModifier)(visNode),
            });
        }
    });
};
const collectEnumVariants = (body, enumDecl, filePath, members) => {
    forEachMemberEntry(body, enumDecl.inCfgTest, (child, doc, inCfgTest) => {
        if (child.type !== "enum_variant")
            return;
        const name = (0, support_1.ownName)(child);
        if (name === undefined)
            return;
        const span = (0, support_1.spanOf)(child, filePath);
        const qualifiedName = `${enumDecl.qualifiedName}.${name}`;
        const identity = (0, support_1.declarationIdentity)(qualifiedName, span.line, span.column);
        const variantBody = child.childForFieldName("body");
        const variantKind = variantBody === null ? "unit" : variantBody.type === "ordered_field_declaration_list" ? "tuple" : "struct";
        const valueNode = child.childForFieldName("value");
        const discriminant = valueNode === null ? undefined : (0, signatures_1.normalizeFragment)(valueNode.text);
        members.push({
            ...span, ...doc, ...(discriminant === undefined ? {} : { discriminant }),
            identity, inCfgTest, kind: "variant", name,
            parentIdentity: enumDecl.identity, parentQualifiedName: enumDecl.qualifiedName, qualifiedName, variantKind,
        });
        if (variantBody !== null && variantBody.type === "field_declaration_list") {
            collectStructFields(variantBody, identity, qualifiedName, inCfgTest, filePath, members);
        }
    });
};
/** Collects non-fn/trait/mod item declarations plus struct/union/enum members and const/static initializers. */
const collectItemDeclaration = (node, frame, doc, inCfgTest, filePath, anchor, options, declarations, members, sites, limits) => {
    const kind = ITEM_DECLARATION_KINDS[node.type];
    if (kind === undefined)
        return undefined;
    if ((kind === "const" || kind === "static") && node.hasError) {
        limits.push((0, support_1.familyLimit)(`Recovered Rust ${kind} in ${filePath} may omit initializer facts.`, ["declaration", "site:initializer", "rust:architecture"]));
    }
    const name = (0, support_1.ownName)(node);
    if (name === undefined)
        return undefined;
    const span = (0, support_1.spanOf)(node, filePath, options?.attributeAnchoredSpans ? anchor : undefined);
    const qualifiedName = [...frame.scopePath, name].join(".");
    const identityLine = node.startPosition.row + 1;
    const identityColumn = node.startPosition.column + 1;
    const identity = (0, support_1.declarationIdentity)(qualifiedName, identityLine, identityColumn);
    const visibility = (0, support_1.visibilityOf)(node);
    const baseDecl = {
        ...span, ...doc, exported: !frame.inImpl && visibility === "pub", identity, identityColumn, identityLine, inCfgTest, kind,
        modulePath: frame.modulePath.join("::"), name,
        ...(frame.modulePathKnown === false ? { modulePathKnown: false } : {}),
        ...(frame.ownerIdentity === undefined ? {} : { parentIdentity: frame.ownerIdentity }),
        ...(frame.owner === undefined ? {} : { parentQualifiedName: frame.owner }),
        qualifiedName, visibility,
    };
    if (kind === "const" || kind === "static") {
        const typeNode = node.childForFieldName("type");
        const valueNode = node.childForFieldName("value");
        const init = valueNode === null ? undefined : (0, initializers_1.classifyExpr)(valueNode);
        const decl = {
            ...baseDecl, hasInitializer: valueNode !== null,
            ...(init === undefined ? {} : {
                initializerKind: init.initializerKind,
                ...(init.initializerType === undefined ? {} : { initializerType: init.initializerType }),
                ...(init.valuePath === undefined ? {} : { valuePath: init.valuePath }),
            }),
            ...(typeNode === null ? {} : { typeText: (0, signatures_1.normalizeFragment)(typeNode.text) }),
        };
        declarations.push(decl);
        if (init?.containerNode !== undefined)
            (0, initializers_1.collectInitializerTree)(init.containerNode, undefined, decl, frame, filePath, sites);
        return decl;
    }
    declarations.push(baseDecl);
    const body = node.childForFieldName("body");
    if ((kind === "struct" || kind === "union") && body !== null) {
        collectStructFields(body, identity, qualifiedName, inCfgTest, filePath, members);
    }
    else if (kind === "enum" && body !== null) {
        collectEnumVariants(body, baseDecl, filePath, members);
    }
    return baseDecl;
};
exports.collectItemDeclaration = collectItemDeclaration;
