"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.pythonExports = void 0;
const simpleString = (node) => {
    if (node.type !== "string")
        return undefined;
    const text = node.text;
    const match = /^(?:'([^'\\\r\n]*)'|"([^"\\\r\n]*)")$/u.exec(text);
    return match?.[1] ?? match?.[2];
};
const staticAll = (root) => {
    const writes = [];
    const isAllName = (node) => node?.type === "identifier" && node.text === "__all__";
    const visitStatement = (node) => {
        if (node.type === "function_definition" || node.type === "class_definition" || node.type === "decorated_definition")
            return;
        if (node.type === "assignment" || node.type === "augmented_assignment") {
            const left = node.childForFieldName("left");
            if (isAllName(left))
                writes.push(node);
        }
        else if (node.type === "call") {
            const fn = node.childForFieldName("function");
            const receiver = fn?.type === "attribute" ? fn.childForFieldName("object") : null;
            if (isAllName(receiver))
                writes.push(node);
        }
        for (const child of node.namedChildren)
            visitStatement(child);
    };
    for (const statement of root.namedChildren) {
        if (statement.type !== "expression_statement") {
            visitStatement(statement);
            continue;
        }
        for (const child of statement.namedChildren)
            visitStatement(child);
    }
    const write = writes[0];
    if (writes.length !== 1 || write === undefined || write.type !== "assignment" ||
        write.parent?.type !== "expression_statement" || write.parent.parent?.type !== "module" ||
        !isAllName(write.childForFieldName("left")))
        return undefined;
    const value = write.childForFieldName("right");
    if (value === null || (value.type !== "list" && value.type !== "tuple"))
        return undefined;
    const names = value.namedChildren.filter(({ type }) => type !== "comment").map(simpleString);
    return names.some((name) => name === undefined) ? undefined : new Set(names);
};
/** Resolve Python module exports from the module's syntax tree, without evaluating it. */
const pythonExports = (root) => {
    const all = staticAll(root);
    return (name) => !name.startsWith("_") && (all === undefined || all.has(name));
};
exports.pythonExports = pythonExports;
