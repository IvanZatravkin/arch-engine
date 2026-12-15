"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.syntaxFacts = exports.moduleAst = void 0;
const syntax_1 = require("./syntax");
/** `struct` and `union` map to "class", `trait` to "interface" and `mod` to "namespace" so no fact type widens. */
const declarationKinds = {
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
const isPassThroughItem = (node) => node.type === "use_declaration" || (node.type === "mod_item" && node.childForFieldName("body") === null);
/** Declarations at file level; `exported` is exactly `pub`, so `pub(crate)` and `pub(super)` items are not exported. */
const moduleAst = (root, filePath, ends = false, attributeAnchoredSpans = false) => {
    const items = (0, syntax_1.itemsOf)(root);
    const declarations = items.flatMap(({ node, outerAnchor }) => {
        const kind = declarationKinds[node.type];
        const name = node.childForFieldName("name")?.text;
        if (kind === undefined || name === undefined)
            return [];
        const visibility = node.namedChildren.find(({ type }) => type === "visibility_modifier");
        const position = (0, syntax_1.spanOf)(node, ends, attributeAnchoredSpans ? outerAnchor : undefined);
        return [{ ...position, defaultExport: false, exported: visibility?.text === "pub", filePath, identityColumn: node.startPosition.column + 1,
                identityLine: node.startPosition.row + 1, kind, name }];
    });
    const firstImpure = items.find(({ node }) => !isPassThroughItem(node));
    const rootInCfgTest = root.namedChildren.some((child) => child.type === "inner_attribute_item" && (0, syntax_1.isPositiveCfgTest)(child.text));
    const declaresModules = !rootInCfgTest && items.some(({ attributes, node }) => node.type === "mod_item" && node.childForFieldName("body") === null && !attributes.some(syntax_1.isPositiveCfgTest));
    return {
        declarations,
        declaresModules,
        exportedDeclarations: declarations.filter(({ exported }) => exported),
        ...(firstImpure === undefined ? {} : { impureBarrelLine: attributeAnchoredSpans && firstImpure.outerAnchor !== undefined
                ? firstImpure.outerAnchor.startPosition.row + 1 : firstImpure.node.startPosition.row + 1 }),
        passThrough: firstImpure === undefined,
    };
};
exports.moduleAst = moduleAst;
/** Collects string literals and `#[cfg(test)]` modules in document order, descending into macro arguments. */
const syntaxFacts = (node, filePath, ends = false, inTestCode = false, inMacro = false) => (0, syntax_1.itemsOf)(node).flatMap(({ node: child, test }) => {
    if (child.type === "string_literal" || child.type === "raw_string_literal") {
        const text = child.text.slice(child.text.indexOf("\"") + 1, child.text.lastIndexOf("\""));
        return [{ ...(0, syntax_1.spanOf)(child, ends), filePath, inMacro, inTestCode: inTestCode || test, kind: "string-literal", text }];
    }
    const own = child.type === "mod_item" && test
        ? [{ ...(0, syntax_1.spanOf)(child, ends), filePath, inline: child.childForFieldName("body") !== null, kind: "test-module" }]
        : [];
    return [...own, ...(0, exports.syntaxFacts)(child, filePath, ends, inTestCode || test, inMacro || child.type === "token_tree")];
});
exports.syntaxFacts = syntaxFacts;
