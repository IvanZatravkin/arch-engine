"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.orderBy = exports.joinByKey = void 0;
const limit = (detail, provider, file) => ({
    detail, kind: "not-collected", ...(provider === undefined ? {} : { provider }),
    ...(file === undefined ? {} : { location: { file, line: 1, column: 1 } }),
});
const compareText = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const candidatesFor = (store, kind) => {
    if (kind === "declaration")
        return store.ofKind("declaration").filter(({ provider, subkind, location }) => provider === "typescript" && subkind === "function" && location.endLine !== undefined && location.endColumn !== undefined);
    return [...store.ofKind("module"), ...store.repositoryFiles()];
};
const joinByKey = (store, input, arg) => {
    const left = new Map();
    const right = new Map();
    const limits = [];
    const keyOf = (entity) => {
        const key = entity.attrs?.joinKey;
        return typeof key === "string" && key.length > 0 ? key : undefined;
    };
    for (const entity of input) {
        const key = keyOf(entity);
        if (key === undefined)
            limits.push(limit(`Evidence row ${entity.id} has no valid joinKey.`, entity.provider, entity.location.file));
        else
            left.set(key, [...(left.get(key) ?? []), entity]);
    }
    for (const entity of candidatesFor(store, arg)) {
        const key = arg === "declaration" ? entity.id : entity.location.file;
        if (left.has(key))
            right.set(key, [...(right.get(key) ?? []), entity]);
    }
    const entities = [];
    for (const [key, rows] of left) {
        const matches = right.get(key) ?? [];
        if (rows.length !== 1) {
            limits.push(limit(`Join key ${key} is ambiguous on the evidence side (${rows.length} rows).`, rows[0]?.provider, rows[0]?.location.file));
            continue;
        }
        if (matches.length > 1) {
            limits.push(limit(`Join key ${key} is ambiguous in the ${arg} population (${matches.length} rows).`, rows[0].provider, rows[0].location.file));
            continue;
        }
        if (matches.length === 0) {
            limits.push(limit(`Join key ${key} has no matching ${arg}.`, rows[0].provider, rows[0].location.file));
            continue;
        }
        const evidence = rows[0];
        const subject = matches[0];
        const additions = Object.fromEntries(Object.entries(evidence.attrs ?? {}).filter(([name]) => name !== "joinKey"));
        const conflict = Object.keys(additions).some((name) => subject.attrs?.[name] !== undefined && subject.attrs[name] !== additions[name]);
        if (conflict) {
            limits.push(limit(`Evidence for ${key} would overwrite a static attribute.`, evidence.provider, subject.location.file));
            continue;
        }
        entities.push({ ...subject, attrs: { ...subject.attrs, ...additions } });
    }
    return { entities, limits };
};
exports.joinByKey = joinByKey;
const orderBy = (input, arg) => {
    const entities = [];
    const limits = [];
    for (const entity of input) {
        const value = entity.attrs?.[arg.attr];
        if (typeof value !== "number" || !Number.isFinite(value)) {
            limits.push(limit(`Cannot rank ${entity.id}: ${arg.attr} is unknown or not finite.`, entity.provider, entity.location.file));
        }
        else
            entities.push(entity);
    }
    entities.sort((a, b) => {
        const delta = a.attrs[arg.attr] - b.attrs[arg.attr];
        return (arg.direction === "asc" ? delta : -delta) || compareText(a.location.file, b.location.file) ||
            a.location.line - b.location.line || a.location.column - b.location.column || compareText(a.id, b.id);
    });
    return { entities, limits };
};
exports.orderBy = orderBy;
