"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.formatSignatureText = formatSignatureText;
exports.formatBatch = formatBatch;
const sync_1 = require("typescript7/sync");
const ts7_session_1 = require("../ts7-session");
const ts7_session_semantics_1 = require("../ts7-session-semantics");
const semantics_1 = require("./semantics");
function formatSignatureText(session, nodes) {
    const { checker } = (0, ts7_session_1.hostForSession)(session);
    const signatures = session.declarationSignatures(nodes);
    return (0, semantics_1.batch)(session, nodes.map((node, i) => ({ node, signature: signatures[i] })), function* ({ node, signature }) {
        if (!signature)
            return undefined;
        return (0, ts7_session_semantics_1.compactEmptyTuples)(yield* checker.signatureToString.gen(signature, node, sync_1.TypeFormatFlags.NoTruncation | sync_1.TypeFormatFlags.WriteArrowStyleSignature));
    });
}
function read(value, failure) {
    const text = value?.trim();
    if (!text)
        return { detail: failure };
    // A rest parameter is valid. A standalone ellipsis in a type or the compiler's omitted-count
    // marker loses part of the contract even when the request disabled normal truncation.
    if (/(?:[:|&=]\s*|\bmore\s*)\.\.\.(?=\s*[,;|&)>\]}]|$)|\.\.\.\s+\d+\s+more\b/u.test(text)) {
        return { detail: "Compiler elided part of the signature." };
    }
    return { text };
}
function formatBatch(nodes, format, failure) {
    const result = new Map();
    const render = (group) => {
        if (!group.length)
            return;
        try {
            const values = format(group);
            for (const [i, node] of group.entries())
                result.set(node, read(values[i], failure));
        }
        catch (error) {
            if (!(error instanceof RangeError))
                throw error;
            if (group.length === 1)
                result.set(group[0], { detail: `${error.name}: ${error.message}` });
            else {
                const mid = group.length >>> 1;
                render(group.slice(0, mid));
                render(group.slice(mid));
            }
        }
    };
    render(nodes);
    return result;
}
