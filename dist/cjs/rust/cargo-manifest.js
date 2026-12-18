"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.isReadableManifest = exports.parseManifest = exports.keyLines = exports.crateTargets = exports.join = exports.dirOf = exports.table = void 0;
/** Purpose: Parse Cargo TOML manifests and resolve target paths from snapshot metadata. */
const node_path_1 = __importDefault(require("node:path"));
const toml_1 = require("../core/toml");
const TARGET_KINDS = ["lib", "bin", "test", "example", "bench"];
const TARGET_DIRS = {
    bench: "benches", bin: "src/bin", example: "examples", test: "tests",
};
const table = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
exports.table = table;
const dirOf = (file) => node_path_1.default.posix.dirname(file).replace(/^\.$/u, "");
exports.dirOf = dirOf;
const join = (dir, rel) => {
    const normalized = node_path_1.default.posix.normalize(dir ? `${dir}/${rel}` : rel).replace(/\/$/u, "");
    return normalized === "." ? "" : normalized;
};
exports.join = join;
/** Resolve declared `[lib]`, `[[bin]]`, `[[test]]`, `[[example]]`, and `[[bench]]` target files. */
const crateTargets = (manifest, dir, pkgName, libRoot, presentFiles) => {
    const targetRoots = [];
    const targets = libRoot === undefined ? [] : [{ kind: "lib", path: libRoot }];
    for (const kind of TARGET_KINDS) {
        const raw = manifest.doc[kind];
        for (const entry of Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]) {
            if (!(0, exports.table)(entry))
                continue;
            let targetPath;
            if (typeof entry.path === "string") {
                targetPath = (0, exports.join)(dir, entry.path);
                targetRoots.push(targetPath);
            }
            else if (kind !== "lib" && typeof entry.name === "string") {
                const direct = (0, exports.join)(dir, `${TARGET_DIRS[kind]}/${entry.name}.rs`);
                const nested = (0, exports.join)(dir, `${TARGET_DIRS[kind]}/${entry.name}/main.rs`);
                const binMain = (0, exports.join)(dir, "src/main.rs");
                targetPath = presentFiles.has(direct) ? direct : presentFiles.has(nested) ? nested
                    : kind === "bin" && entry.name === pkgName && presentFiles.has(binMain) ? binMain : direct;
            }
            if (targetPath !== undefined && !targets.some((t) => t.kind === kind && t.path === targetPath)) {
                targets.push({ kind, path: targetPath });
            }
        }
    }
    return { targetRoots, targets };
};
exports.crateTargets = crateTargets;
/** First declaration line for each dotted TOML key, including keys inside inline tables. */
const keyLines = (ast) => {
    const lines = new Map();
    const note = (parts, line) => {
        for (let i = 1; i <= parts.length; i += 1) {
            const key = JSON.stringify(parts.slice(0, i).map(String));
            if (!lines.has(key) || lines.get(key) > line)
                lines.set(key, line);
        }
    };
    const name = (key) => key.type === "TOMLBare" ? key.name : key.value;
    const walk = (prefix, entry) => {
        const parts = [...prefix, ...entry.key.keys.map(name)];
        note(parts, entry.loc.start.line);
        if (entry.value.type === "TOMLInlineTable")
            for (const child of entry.value.body)
                walk(parts, child);
    };
    for (const entry of ast.body[0].body) {
        if (entry.type === "TOMLKeyValue")
            walk([], entry);
        else {
            note(entry.resolvedKey, entry.loc.start.line);
            for (const child of entry.body)
                walk(entry.resolvedKey.map(String), child);
        }
    }
    return (parts) => lines.get(JSON.stringify(parts));
};
exports.keyLines = keyLines;
const parseManifest = (parser, file, text, limits) => {
    try {
        const ast = parser.parseTOML(text);
        return { doc: parser.getStaticTOMLValue(ast), file, lineOf: (0, exports.keyLines)(ast) };
    }
    catch (error) {
        const line = error.lineNumber;
        limits.push({ file, ...(line === undefined ? {} : { line }), kind: "parse-error", detail: error instanceof Error ? error.message : String(error) });
        return undefined;
    }
};
exports.parseManifest = parseManifest;
/** True when the manifest was captured and parses, whether or not it declares a package. */
const isReadableManifest = (files, file) => {
    const parser = (0, toml_1.loadTomlParser)();
    const text = files.text(file);
    return parser !== undefined && text !== undefined && (0, exports.parseManifest)(parser, file, text, []) !== undefined;
};
exports.isReadableManifest = isReadableManifest;
