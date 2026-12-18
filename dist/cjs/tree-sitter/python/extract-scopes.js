"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.extractPythonScopesAndCalls = void 0;
const extract_imports_1 = require("./extract-imports");
const PATTERN_NODES = new Set([
    "as_pattern_target", "pattern_list", "tuple_pattern", "list_pattern", "tuple", "list", "parenthesized_expression",
]);
const PARAMETER_NODES = new Set([
    "typed_parameter", "default_parameter", "typed_default_parameter",
    "list_splat_pattern", "dictionary_splat_pattern",
]);
const CONDITIONAL_ANCESTORS = new Set([
    "if_statement", "elif_clause", "else_clause", "try_statement", "except_clause",
    "except_group_clause", "finally_clause", "with_statement", "match_statement", "case_clause",
]);
const nodeKey = (node) => `${node.startIndex}:${node.endIndex}:${node.type}`;
const start = (node) => ({
    startColumn: node.startPosition.column + 1,
    startLine: node.startPosition.row + 1,
});
const scopeId = (node, kind) => {
    if (kind === "module")
        return "module";
    const prefix = kind === "function" ? "fn" : kind === "class" ? "class" : kind === "lambda" ? "lambda" : "comp";
    return `${prefix}:${node.startPosition.row + 1}:${node.startPosition.column + 1}`;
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
const conditionalInScope = (node, scopeNode) => {
    let cursor = node.parent;
    while (cursor !== null && cursor.id !== scopeNode.id) {
        if (CONDITIONAL_ANCESTORS.has(cursor.type))
            return true;
        cursor = cursor.parent;
    }
    return false;
};
const targets = (node) => {
    if (node === null)
        return [];
    if (node.type === "identifier")
        return [node];
    if (!PATTERN_NODES.has(node.type))
        return [];
    return node.namedChildren.flatMap((child) => targets(child));
};
const parameterTargets = (node) => {
    if (node.type === "identifier")
        return [node];
    if (!PARAMETER_NODES.has(node.type))
        return [];
    const name = node.childForFieldName("name");
    if (name !== null)
        return targets(name);
    const first = node.namedChildren[0];
    return first === undefined ? [] : targets(first);
};
const parameterNodes = (node) => {
    if (PARAMETER_NODES.has(node.type) || node.type === "identifier")
        return [node];
    return node.namedChildren.flatMap(parameterNodes);
};
const aliasTarget = (node) => {
    const alias = node.childForFieldName("alias") ?? node.namedChildren.find((child) => child.type === "as_pattern") ?? null;
    if (alias === null)
        return null;
    return alias.type === "identifier" ? alias : alias.childForFieldName("alias") ?? alias.namedChildren.at(-1) ?? null;
};
const attributeChain = (node) => {
    if (node.type === "identifier")
        return [node.text];
    if (node.type !== "attribute")
        return null;
    const object = node.childForFieldName("object");
    const attribute = node.childForFieldName("attribute");
    if (object === null || attribute?.type !== "identifier")
        return null;
    const prefix = attributeChain(object);
    return prefix === null ? null : [...prefix, attribute.text];
};
const extractPythonScopesAndCalls = (rootNode, _file) => {
    const rootScope = {
        bindings: [], globals: new Set(), id: "module", kind: "module", lastStarImportOrder: -1,
        node: rootNode, nonlocals: new Set(), parentId: null,
    };
    const scopes = new Map([[rootScope.id, rootScope]]);
    const scopeByNode = new Map([[nodeKey(rootNode), rootScope.id]]);
    const calls = [];
    const addBinding = (scope, node, kind, conditionalNode = node, order = orderInScope(node, scope.node)) => {
        // Definition entities are anchored at the declaration node, not the name token.
        scope.bindings.push({
            conditional: conditionalInScope(conditionalNode, scope.node),
            kind,
            name: node.text,
            order,
            ...start(kind === "def" || kind === "class" ? conditionalNode : node),
        });
    };
    const addParameters = (scope, parameters) => {
        if (parameters === null)
            return;
        for (const parameter of parameterNodes(parameters)) {
            for (const name of parameterTargets(parameter))
                addBinding(scope, name, "param", parameter, -1);
        }
    };
    const createScope = (node, kind, parent) => {
        const created = {
            bindings: [], globals: new Set(), id: scopeId(node, kind), kind, lastStarImportOrder: -1,
            node, nonlocals: new Set(), parentId: parent.id,
        };
        scopes.set(created.id, created);
        scopeByNode.set(nodeKey(node), created.id);
        return created;
    };
    const writeOwner = (scope, name) => {
        if (scope.globals.has(name))
            return rootScope;
        if (!scope.nonlocals.has(name))
            return scope;
        let owner = scope.parentId === null ? undefined : scopes.get(scope.parentId);
        while (owner !== undefined && owner.kind !== "function" && owner.kind !== "lambda") {
            owner = owner.parentId === null ? undefined : scopes.get(owner.parentId);
        }
        return owner;
    };
    const moduleExecutionOrder = (node, scope) => {
        let cursor = scope;
        while (cursor !== undefined && cursor.kind !== "module") {
            if (cursor.kind === "function" || cursor.kind === "lambda")
                return undefined;
            cursor = cursor.parentId === null ? undefined : scopes.get(cursor.parentId);
        }
        return cursor === undefined ? undefined : orderInScope(node, rootScope.node);
    };
    const addWrite = (scope, node, kind, conditionalNode = node) => {
        const owner = writeOwner(scope, node.text);
        if (owner !== undefined)
            addBinding(owner, node, kind, conditionalNode, orderInScope(conditionalNode, owner.node));
    };
    const walk = (node, current) => {
        scopeByNode.set(nodeKey(node), current.id);
        if (node.type === "call") {
            const functionNode = node.childForFieldName("function");
            const chain = functionNode === null ? null : attributeChain(functionNode);
            const calleeKind = functionNode?.type === "identifier" ? "bare" : chain === null ? "dynamic" : "attribute";
            const order = moduleExecutionOrder(node, current);
            calls.push({
                calleeKind,
                chain: chain === null ? [] : chain,
                ...(order === undefined ? {} : { order }),
                scopeId: current.id,
                siteKey: `${node.startPosition.row + 1}:${node.startPosition.column + 1}:${node.endPosition.row + 1}:${node.endPosition.column + 1}`,
                text: node.text,
            });
        }
        if (node.type === "function_definition" || node.type === "class_definition") {
            const name = node.childForFieldName("name");
            const definition = node.parent?.type === "decorated_definition" ? node.parent : node;
            if (name !== null)
                addBinding(current, name, node.type === "function_definition" ? "def" : "class", definition);
            const kind = node.type === "function_definition" ? "function" : "class";
            const nested = createScope(node, kind, current);
            if (kind === "function")
                addParameters(nested, node.childForFieldName("parameters"));
            const body = node.childForFieldName("body");
            for (const child of node.namedChildren)
                walk(child, child.id === body?.id ? nested : current);
            return;
        }
        if (node.type === "lambda") {
            const nested = createScope(node, "lambda", current);
            addParameters(nested, node.childForFieldName("parameters"));
            const body = node.childForFieldName("body");
            for (const child of node.namedChildren)
                walk(child, child.id === body?.id ? nested : current);
            return;
        }
        if (["list_comprehension", "set_comprehension", "dictionary_comprehension", "generator_expression"].includes(node.type)) {
            const nested = createScope(node, "comprehension", current);
            const firstClause = node.namedChildren.find((child) => child.type === "for_in_clause");
            for (const child of node.namedChildren) {
                if (child.id !== firstClause?.id) {
                    walk(child, nested);
                    continue;
                }
                scopeByNode.set(nodeKey(child), nested.id);
                const left = child.childForFieldName("left") ?? child.childForFieldName("target") ?? child.namedChildren[0] ?? null;
                for (const target of targets(left))
                    addBinding(nested, target, "loop", child);
                const iterable = child.childForFieldName("right");
                for (const part of child.namedChildren)
                    walk(part, part.id === iterable?.id ? current : nested);
            }
            return;
        }
        if (node.type === "assignment" || node.type === "augmented_assignment") {
            const left = node.childForFieldName("left") ?? node.namedChildren[0] ?? null;
            for (const target of targets(left))
                addWrite(current, target, "assign", node);
        }
        else if (node.type === "named_expression") {
            const name = node.childForFieldName("name") ?? node.namedChildren[0] ?? null;
            let destination = current;
            while (destination.kind !== "function" && destination.kind !== "lambda" && destination.kind !== "module" && destination.parentId !== null) {
                destination = scopes.get(destination.parentId);
            }
            for (const target of targets(name))
                addWrite(destination, target, "assign", node);
        }
        else if (node.type === "for_statement" || node.type === "for_in_clause") {
            const left = node.childForFieldName("left") ?? node.childForFieldName("target") ?? node.namedChildren[0] ?? null;
            for (const target of targets(left))
                addWrite(current, target, "loop", node);
        }
        else if (node.type === "with_item" || node.type === "except_clause") {
            const target = aliasTarget(node);
            for (const name of targets(target))
                addWrite(current, name, "assign", node);
        }
        else if (node.type === "delete_statement") {
            for (const target of node.namedChildren.flatMap(targets))
                addWrite(current, target, "del", node);
        }
        else if (node.type === "global_statement" || node.type === "nonlocal_statement") {
            const names = node.namedChildren.filter((child) => child.type === "identifier").map(({ text }) => text);
            for (const name of names)
                (node.type === "global_statement" ? current.globals : current.nonlocals).add(name);
        }
        for (const child of node.namedChildren)
            walk(child, current);
    };
    walk(rootNode, rootScope);
    const scopeIdOf = (node) => {
        let cursor = node;
        while (cursor !== null) {
            const found = scopeByNode.get(nodeKey(cursor));
            if (found !== undefined)
                return found;
            cursor = cursor.parent;
        }
        return rootScope.id;
    };
    for (const imported of (0, extract_imports_1.extractPythonImports)(rootNode, _file, scopeIdOf)) {
        const scope = scopes.get(imported.scopeId);
        if (scope === undefined)
            continue;
        if (imported.kind === "star") {
            scope.lastStarImportOrder = Math.max(scope.lastStarImportOrder, imported.order);
            continue;
        }
        const [line = 1, column = 1] = imported.siteKey.split(":").map(Number);
        scope.bindings.push({
            conditional: imported.conditional, kind: "import", name: imported.boundName,
            order: imported.order, startColumn: column, startLine: line,
        });
    }
    const outputScopes = [...scopes.values()].map((scope) => ({
        bindings: scope.bindings,
        globals: [...scope.globals],
        id: scope.id,
        kind: scope.kind,
        lastStarImportOrder: scope.lastStarImportOrder,
        nonlocals: [...scope.nonlocals],
        parentId: scope.parentId,
    }));
    return { calls, scopeIdOf, scopes: outputScopes };
};
exports.extractPythonScopesAndCalls = extractPythonScopesAndCalls;
