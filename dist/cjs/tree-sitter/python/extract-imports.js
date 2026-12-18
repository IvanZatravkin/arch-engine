"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.extractPythonImports = void 0;
const CONDITIONAL_ANCESTORS = new Set([
    "if_statement", "elif_clause", "else_clause", "try_statement", "except_clause",
    "except_group_clause", "finally_clause", "with_statement", "match_statement", "case_clause",
]);
const IMPORT_ITEMS = new Set(["aliased_import", "dotted_name", "wildcard_import"]);
const keyOf = (node) => {
    const start = node.startPosition;
    const end = node.endPosition;
    return `${start.row + 1}:${start.column + 1}:${end.row + 1}:${end.column + 1}`;
};
const scopeNodeOf = (node, scopeIdOf) => {
    const scopeId = scopeIdOf(node);
    let scope = node;
    while (scope.parent !== null && scopeIdOf(scope.parent) === scopeId)
        scope = scope.parent;
    return scope;
};
const orderInScope = (node, scopeNode) => {
    const body = scopeNode.type === "module" ? scopeNode : scopeNode.childForFieldName("body");
    if (body === null)
        return 0;
    let statement = node;
    while (statement.parent !== null && statement.parent.id !== body.id)
        statement = statement.parent;
    return Math.max(0, body.namedChildren.findIndex((child) => child.id === statement.id));
};
const isConditional = (node, scopeNode) => {
    let cursor = node.parent;
    while (cursor !== null && cursor.id !== scopeNode.id) {
        if (CONDITIONAL_ANCESTORS.has(cursor.type))
            return true;
        cursor = cursor.parent;
    }
    return false;
};
const importItems = (node, afterIndex = -1) => {
    const found = [];
    const visit = (cursor) => {
        if (cursor.startIndex >= afterIndex && IMPORT_ITEMS.has(cursor.type)) {
            found.push(cursor);
            return;
        }
        for (const child of cursor.namedChildren)
            visit(child);
    };
    visit(node);
    return found;
};
const fieldOrChild = (node, field, index) => node.childForFieldName(field) ?? node.namedChildren[index] ?? null;
const importName = (node) => {
    const nameNode = node.type === "aliased_import" ? fieldOrChild(node, "name", 0) : node;
    const aliasNode = node.type === "aliased_import" ? fieldOrChild(node, "alias", 1) : null;
    return {
        name: nameNode.text,
        nameNode,
        ...(aliasNode === null ? {} : { alias: aliasNode.text }),
    };
};
const relativeParts = (moduleNode) => {
    const prefix = moduleNode.type === "relative_import"
        ? moduleNode.namedChildren.find((child) => child.type === "import_prefix")
        : undefined;
    const findDottedName = (node) => {
        if (node.type === "dotted_name")
            return node;
        for (const child of node.namedChildren) {
            const found = findDottedName(child);
            if (found !== undefined)
                return found;
        }
        return undefined;
    };
    return {
        dots: prefix?.text.match(/\./gu)?.length ?? 0,
        modulePath: findDottedName(moduleNode)?.text ?? "",
    };
};
const entry = (site, scopeId, order, conditional, values) => ({
    ...values,
    conditional,
    order,
    scopeId,
    siteKey: keyOf(site),
});
const extractPythonImports = (rootNode, _file, scopeIdOf) => {
    const result = [];
    const visit = (node) => {
        if (node.type === "import_statement") {
            const scopeId = scopeIdOf(node);
            const scopeNode = scopeNodeOf(node, scopeIdOf);
            const order = orderInScope(node, scopeNode);
            const conditional = isConditional(node, scopeNode);
            for (const item of importItems(node)) {
                const { alias, name, nameNode } = importName(item);
                const boundName = alias ?? name.split(".")[0] ?? name;
                result.push(entry(nameNode, scopeId, order, conditional, {
                    alias, boundName, dots: 0, fullModulePath: name, kind: "import", modulePath: "",
                }));
            }
        }
        else if (node.type === "import_from_statement") {
            const moduleNode = node.childForFieldName("module_name") ?? node.namedChildren[0];
            if (moduleNode !== undefined) {
                const scopeId = scopeIdOf(node);
                const scopeNode = scopeNodeOf(node, scopeIdOf);
                const order = orderInScope(node, scopeNode);
                const conditional = isConditional(node, scopeNode);
                const { dots, modulePath } = relativeParts(moduleNode);
                for (const item of importItems(node, moduleNode.endIndex)) {
                    if (item.type === "wildcard_import") {
                        result.push(entry(moduleNode, scopeId, order, conditional, {
                            boundName: "*", dots, fullModulePath: modulePath, kind: "star", modulePath,
                        }));
                        continue;
                    }
                    const { alias, name } = importName(item);
                    result.push(entry(moduleNode, scopeId, order, conditional, {
                        alias, boundName: alias ?? name, dots, fullModulePath: modulePath,
                        importedName: name, kind: "from", modulePath,
                    }));
                }
            }
        }
        for (const child of node.namedChildren)
            visit(child);
    };
    visit(rootNode);
    return result;
};
exports.extractPythonImports = extractPythonImports;
