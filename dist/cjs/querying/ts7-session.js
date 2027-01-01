"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.withQuerySession = exports.acquireQuerySession = exports.requireQuerySession = exports.bindSessionDeclarations = exports.registerSessionSymbols = exports.handlesForSession = exports.hostForSession = void 0;
/** Purpose: Lease a read-only TypeScript query session for the lifetime of synchronous collection. */
const ast = __importStar(require("typescript7/ast"));
const review_evidence_1 = require("./review-evidence");
const ts7_host_1 = require("./ts7-host");
const ts7_session_handles_1 = require("./ts7-session-handles");
const ts7_session_semantics_1 = require("./ts7-session-semantics");
const active = new WeakMap();
const stateFor = (session) => {
    const state = active.get(session);
    if (state === undefined)
        throw new Error("TypeScript query session is closed.");
    return state;
};
const hostForSession = (session) => stateFor(session).host;
exports.hostForSession = hostForSession;
const handlesForSession = (session) => stateFor(session).resolve;
exports.handlesForSession = handlesForSession;
const registerSessionSymbols = (session, symbols) => {
    const { owned } = stateFor(session);
    for (const symbol of symbols)
        if (symbol)
            owned.add(symbol);
};
exports.registerSessionSymbols = registerSessionSymbols;
const bindSessionDeclarations = (session, resolver) => {
    stateFor(session).declarationAt = resolver;
};
exports.bindSessionDeclarations = bindSessionDeclarations;
const requireQuerySession = (context) => {
    if (context.session === undefined)
        throw new Error("Typed fact query requires a configured TypeScript project.");
    stateFor(context.session);
    return context.session;
};
exports.requireQuerySession = requireQuerySession;
const sessionFor = (input, host) => {
    const { files } = input;
    const owned = new WeakSet();
    const paths = new WeakMap([...host.sources].map(([file, source]) => [source, file]));
    const current = () => (0, exports.hostForSession)(session);
    const relative = (file) => {
        current();
        return files.relative(file);
    };
    const sourceFor = (path) => {
        const file = relative(path);
        return file === undefined ? undefined : current().sources.get(file);
    };
    const isLibrary = (source) => {
        const host = current();
        // Different programs share pinned paths. The program retains its own materialized source.
        return host.isLibrary(source) && host.program.getSourceFile(source.fileName) === source;
    };
    const dependencyPathOf = (source) => current().dependencyPathOf(source);
    const isDependency = (source) => dependencyPathOf(source) !== undefined;
    const validate = (node) => {
        current();
        const source = node.getSourceFile?.();
        if (!source || (!paths.has(source) && !isLibrary(source) && !isDependency(source))) {
            throw new Error("Compiler node belongs to a different query session.");
        }
    };
    const positionOf = (node) => {
        validate(node);
        const source = node.getSourceFile();
        const file = paths.get(source) ?? dependencyPathOf(source) ?? source.fileName;
        const start = node.getStart(source);
        const end = node.getEnd();
        const first = source.getLineAndCharacterOfPosition(start);
        const last = source.getLineAndCharacterOfPosition(end);
        return {
            file, start, end, line: first.line + 1, column: first.character + 1,
            endLine: last.line + 1, endColumn: last.character + 1,
        };
    };
    const resolve = (0, ts7_session_handles_1.handleResolver)(current, validate);
    const session = {
        ast, sourceFor, relative, positionOf,
        configuredFiles: host.configuredFiles,
        syntacticDiagnostics: Object.freeze([...host.syntacticDiagnostics]),
        pathOf: (source) => {
            current();
            return paths.get(source);
        },
        isLibrary, isDependency, dependencyPathOf,
        declarationAt: (node) => {
            const state = stateFor(session);
            state.declarationAt ??= (0, review_evidence_1.collectSessionDeclarations)(session, input.sourceModules
                .map(({ filePath }) => filePath)
                .filter((file) => sourceFor(file) !== undefined)
                .sort((a, b) => a.localeCompare(b)));
            return state.declarationAt(node);
        },
        resolutionOf: (literal) => {
            validate(literal);
            return current().resolutionOf(literal);
        },
        ...(0, ts7_session_semantics_1.semanticQueries)(current, validate, owned, resolve),
    };
    active.set(session, { host, owned, resolve });
    return Object.freeze(session);
};
const acquireQuerySession = (input) => {
    const lease = (0, ts7_host_1.acquireTs7Host)(input);
    try {
        const session = sessionFor(input, lease.host);
        return {
            session,
            close() {
                if (active.delete(session))
                    lease.close();
            },
        };
    }
    catch (error) {
        lease.close();
        throw error;
    }
};
exports.acquireQuerySession = acquireQuerySession;
const withQuerySession = (input, run) => {
    const lease = (0, exports.acquireQuerySession)(input);
    try {
        const result = run(lease.session);
        if (typeof result?.then === "function") {
            throw new Error("TypeScript query sessions require a synchronous callback.");
        }
        return result;
    }
    finally {
        lease.close();
    }
};
exports.withQuerySession = withQuerySession;
