"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.handleResolver = void 0;
const ts7_session_semantics_1 = require("./ts7-session-semantics");
const handleResolver = (current, validate) => {
    const answers = new Map();
    const get = (handle) => answers.get(handle.sourceFileId)?.get(handle.index);
    const has = (sourceFileId, index) => answers.get(sourceFileId)?.has(index) ?? false;
    return (handles) => {
        const host = current();
        const distinct = new Map();
        const distinctList = [];
        for (const handle of handles) {
            const { sourceFileId, index } = handle;
            if (has(sourceFileId, index))
                continue;
            let inner = distinct.get(sourceFileId);
            if (!inner) {
                inner = new Map();
                distinct.set(sourceFileId, inner);
            }
            if (!inner.has(index)) {
                inner.set(index, handle);
                distinctList.push(handle);
            }
        }
        // Fetch each unmaterialized library at most once before the rest of its handles.
        const first = new Map();
        for (const handle of distinctList)
            first.set(handle.sourceFileId, handle);
        const rest = distinctList.filter((handle) => first.get(handle.sourceFileId) !== handle);
        for (const group of [[...first.values()], rest]) {
            const resolved = (0, ts7_session_semantics_1.batched)(host, group, (handle) => handle.resolve.gen());
            for (const [i, node] of resolved.entries()) {
                if (node)
                    validate(node);
                const handle = group[i];
                let inner = answers.get(handle.sourceFileId);
                if (!inner) {
                    inner = new Map();
                    answers.set(handle.sourceFileId, inner);
                }
                inner.set(handle.index, node);
            }
        }
        return (handle) => {
            current();
            return handle ? get(handle) : undefined;
        };
    };
};
exports.handleResolver = handleResolver;
