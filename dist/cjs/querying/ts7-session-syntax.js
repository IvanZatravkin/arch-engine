"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.withSyntaxSource = exports.syntaxPosition = exports.isChecked = exports.selectedSource = void 0;
const sync_1 = require("typescript7/sync");
const ts7_libraries_1 = require("../snapshot/ts7-libraries");
const ts7_host_files_1 = require("./ts7-host-files");
const ts7_session_1 = require("./ts7-session");
const selectedSource = (session, file) => {
    const source = (0, ts7_session_1.hostForSession)(session).syntaxFor(file);
    if (!source)
        throw new Error(`Selected source is not loaded: ${file}`);
    return source;
};
exports.selectedSource = selectedSource;
const isChecked = (session, source) => session.pathOf(source) !== undefined;
exports.isChecked = isChecked;
const syntaxPosition = (session, node) => {
    const source = node.getSourceFile();
    if ((0, exports.isChecked)(session, source))
        return session.positionOf(node);
    const file = session.relative(source.fileName);
    if (file === undefined || (0, ts7_session_1.hostForSession)(session).syntaxFor(file) !== source) {
        throw new Error("Syntax belongs to a different query session.");
    }
    const start = node.getStart(source);
    const end = node.getEnd();
    const first = source.getLineAndCharacterOfPosition(start);
    const last = source.getLineAndCharacterOfPosition(end);
    return {
        file, start, end, line: first.line + 1, column: first.character + 1,
        endLine: last.line + 1, endColumn: last.character + 1,
    };
};
exports.syntaxPosition = syntaxPosition;
const withSyntaxSource = (text, scriptKind, run) => {
    const api = new sync_1.API({
        tsserverPath: (0, ts7_libraries_1.loadTs7Libraries)().executable, cwd: "/", fs: (0, ts7_host_files_1.closedFileSystem)(new Map()),
        useCaseSensitiveFileNames: true, runExternalCode: false,
    });
    try {
        const lease = api.createSourceFile("/input.ts", text, { scriptKind });
        try {
            const result = run(lease.sourceFile);
            if (typeof result?.then === "function") {
                throw new Error("TypeScript syntax sources require a synchronous callback.");
            }
            return result;
        }
        finally {
            lease.dispose();
        }
    }
    finally {
        api.close();
    }
};
exports.withSyntaxSource = withSyntaxSource;
