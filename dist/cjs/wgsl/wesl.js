"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.createWeslContext = exports.createWeslResolver = void 0;
/** Purpose: Scan WESL import declarations and resolve them against the captured snapshot. */
const node_path_1 = __importDefault(require("node:path"));
const toml_1 = require("../core/toml");
const TOP_KEYWORDS = new Set(["fn", "struct", "const", "var", "alias", "override", "enable", "requires", "diagnostic", "import"]);
const UNCAPTURED_REASONS = new Set(["too-large", "over-budget", "symlink-not-followed", "not-selected"]);
const PUNCT = { "{": "lbrace", "}": "rbrace", ",": "comma", ";": "semi", "@": "at" };
const isTable = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const dirOf = (filePath) => { const d = node_path_1.default.posix.dirname(filePath); return d === "." ? "" : d; };
const normalizePosix = (raw) => {
    const trimmed = raw.replace(/^\/+|\/+$/gu, ""), norm = node_path_1.default.posix.normalize(trimmed === "" ? "." : trimmed).replace(/\/$/u, "");
    const value = norm === "." ? "" : norm;
    return { path: value, escapes: value === ".." || value.startsWith("../") };
};
const joinPosix = (...parts) => {
    const nonEmpty = parts.filter((part) => part.length > 0);
    return nonEmpty.length === 0 ? "" : node_path_1.default.posix.normalize(nonEmpty.join("/")).replace(/^\.$/u, "");
};
const localName = (item) => item.alias ?? item.segments.at(-1);
const scanImports = (source) => {
    let index = 0, line = 1, column = 1, lookahead;
    const advance = (count = 1) => {
        for (let s = 0; s < count && index < source.length; s++, index++) {
            if (source[index] === "\n") {
                line++;
                column = 1;
            }
            else
                column++;
        }
    };
    const word = /[\p{XID_Continue}_]+/uy;
    const readToken = () => {
        while (index < source.length) {
            const ch = source[index];
            if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
                advance();
                continue;
            }
            if (ch === "/" && source[index + 1] === "/") {
                advance(2);
                while (index < source.length && source[index] !== "\n")
                    advance();
                continue;
            }
            if (ch === "/" && source[index + 1] === "*") {
                advance(2);
                for (let d = 1; index < source.length && d > 0;) {
                    if (source[index] === "/" && source[index + 1] === "*") {
                        d++;
                        advance(2);
                    }
                    else if (source[index] === "*" && source[index + 1] === "/") {
                        d--;
                        advance(2);
                    }
                    else
                        advance();
                }
                continue;
            }
            break;
        }
        if (index >= source.length)
            return { kind: "eof", text: "", line, column, endLine: line, endColumn: column };
        const sl = line, sc = column, ch = source[index];
        if (ch === ":" && source[index + 1] === ":") {
            advance(2);
            return { kind: "colon2", text: "::", line: sl, column: sc, endLine: line, endColumn: column };
        }
        if (ch in PUNCT) {
            advance();
            return { kind: PUNCT[ch], text: ch, line: sl, column: sc, endLine: line, endColumn: column };
        }
        word.lastIndex = index;
        const text = word.exec(source)?.[0];
        if (text) {
            advance(text.length);
            return { kind: /^[\p{XID_Start}_]/u.test(text) ? "ident" : "other", text, line: sl, column: sc, endLine: line, endColumn: column };
        }
        advance();
        return { kind: "other", text: ch, line: sl, column: sc, endLine: line, endColumn: column };
    };
    const peek = () => (lookahead ??= readToken());
    const items = [];
    const uses = new Map();
    let braceDepth = 0, afterSeparator = false;
    while (peek().kind !== "eof") {
        const first = peek();
        lookahead = undefined;
        if (first.kind === "ident" && !afterSeparator && uses.has(first.text) && uses.get(first.text) !== "module") {
            uses.set(first.text, peek().kind === "colon2" ? "module" : "item");
        }
        afterSeparator = first.kind === "colon2";
        if (first.kind === "lbrace") {
            braceDepth++;
            continue;
        }
        if (first.kind === "rbrace") {
            if (braceDepth > 0)
                braceDepth--;
            continue;
        }
        if (braceDepth !== 0 || first.kind !== "ident" || first.text !== "import")
            continue;
        let endLine = first.endLine, endColumn = first.endColumn;
        const rawParts = [], leaves = [];
        const nextTok = () => {
            const tok = peek();
            lookahead = undefined;
            endLine = tok.endLine;
            endColumn = tok.endColumn;
            if (tok.text.length > 0)
                rawParts.push(tok.text);
            return tok;
        };
        const parseBranch = (prefix) => {
            const tok = peek();
            if (prefix.length > 0 && tok.kind === "other" && tok.text === "*") {
                const starTok = nextTok();
                leaves.push({ kind: "leaf", segments: [...prefix, "*"], line: starTok.line, column: starTok.column, endLine: starTok.endLine, endColumn: starTok.endColumn, statementLine: first.line, statementColumn: first.column });
                return undefined;
            }
            if (tok.kind === "lbrace") {
                nextTok();
                if (peek().kind === "rbrace")
                    return "Empty import group";
                while (true) {
                    const err = parseBranch(prefix);
                    if (err !== undefined)
                        return err;
                    if (peek().kind === "comma") {
                        nextTok();
                        if (peek().kind === "rbrace")
                            break;
                        continue;
                    }
                    if (peek().kind === "rbrace")
                        break;
                    return `Unexpected token "${peek().text || "EOF"}" in import group`;
                }
                nextTok();
                return undefined;
            }
            if (tok.kind !== "ident" || tok.text === "as")
                return `Unexpected token "${tok.text || "EOF"}" in import declaration`;
            const startTok = nextTok(), segments = [...prefix, startTok.text];
            let leafEndLine = startTok.endLine, leafEndColumn = startTok.endColumn, alias;
            while (peek().kind === "colon2") {
                nextTok();
                if (peek().kind === "lbrace" || (peek().kind === "other" && peek().text === "*"))
                    return parseBranch(segments);
                if (peek().kind !== "ident" || peek().text === "as")
                    return "Expected identifier or \"{\" after \"::\" in import";
                const seg = nextTok();
                segments.push(seg.text);
                leafEndLine = seg.endLine;
                leafEndColumn = seg.endColumn;
            }
            if (peek().kind === "ident" && peek().text === "as") {
                nextTok();
                if (peek().kind !== "ident" || peek().text === "as")
                    return "Expected alias identifier after \"as\" in import";
                const aliasTok = nextTok();
                alias = aliasTok.text;
                leafEndLine = aliasTok.endLine;
                leafEndColumn = aliasTok.endColumn;
            }
            leaves.push({ kind: "leaf", segments, ...(alias === undefined ? {} : { alias }), line: startTok.line, column: startTok.column, endLine: leafEndLine, endColumn: leafEndColumn, statementLine: first.line, statementColumn: first.column });
            return undefined;
        };
        let error = parseBranch([]);
        if (error === undefined && peek().kind !== "semi")
            error = "Expected \";\" at end of import declaration";
        if (error === undefined) {
            nextTok();
            items.push(...leaves);
            for (const leaf of leaves)
                uses.set(localName(leaf), "unused");
        }
        else {
            while (peek().kind !== "eof") {
                const p = peek();
                if (p.kind === "semi") {
                    nextTok();
                    break;
                }
                if (p.kind === "at" || p.kind === "rbrace" || (p.kind === "ident" && TOP_KEYWORDS.has(p.text)))
                    break;
                nextTok();
            }
            items.push({ kind: "malformed", line: first.line, column: first.column, endLine, endColumn, statementLine: first.line, statementColumn: first.column, specifier: rawParts.join(" ") || "import", detail: error });
        }
    }
    return { items, uses };
};
const createWeslResolver = (context, explicitRoot) => (0, exports.createWeslContext)(context, explicitRoot).resolve;
exports.createWeslResolver = createWeslResolver;
const createWeslContext = (context, explicitRoot) => {
    const allFiles = context.files.listFiles();
    const captured = new Set(allFiles.filter((file) => context.files.text(file) !== undefined));
    const uncapturedFiles = new Map(context.files.provenance.limits.filter((entry) => entry.kind !== "directory").map((entry) => [entry.path, entry]));
    const known = new Set([...allFiles, ...uncapturedFiles.keys()]);
    const shaderPaths = new Map();
    for (const file of known) {
        if (!/\.w[ge]sl$/iu.test(file))
            continue;
        const key = file.slice(0, -4) + file.slice(-4).toLowerCase();
        if (!shaderPaths.has(key) || key === file)
            shaderPaths.set(key, file);
    }
    const uncapturedDirs = context.files.provenance.limits.filter((entry) => entry.kind === "directory").map((entry) => normalizePosix(entry.path).path);
    const configCache = new Map();
    const loadManifest = (configPath) => {
        const cached = configCache.get(configPath);
        if (cached !== undefined)
            return cached;
        const uncaptured = uncapturedFiles.get(configPath), text = context.files.text(configPath);
        const makeLimit = (kind, detail, uncapturedConfig = false, line) => ({ limited: true, uncapturedConfig, limit: { filePath: configPath, ...(line === undefined ? {} : { line }), kind, families: ["imports", "site:import"], detail } });
        let state;
        if (uncaptured !== undefined && UNCAPTURED_REASONS.has(uncaptured.reason))
            state = makeLimit("uncaptured", `WESL manifest ${configPath} was not captured (${uncaptured.reason})`, true);
        else if (text === undefined) {
            if (known.has(configPath))
                state = makeLimit("uncaptured", `WESL manifest ${configPath} was not captured`, true);
        }
        else {
            const parser = (0, toml_1.loadTomlParser)();
            if (parser === undefined)
                state = makeLimit("not-collected", `Cannot parse ${configPath}: toml-eslint-parser is unavailable`);
            else
                try {
                    const doc = parser.getStaticTOMLValue(parser.parseTOML(text)), rootTable = isTable(doc) ? doc : {};
                    const rawRoot = "root" in rootTable ? rootTable.root : undefined;
                    if (rawRoot === undefined)
                        state = { limited: false, root: joinPosix(dirOf(configPath), "shaders") };
                    else if (typeof rawRoot !== "string" || rawRoot.trim().length === 0)
                        state = makeLimit("parse-error", `${configPath} root must be a non-empty string`);
                    else {
                        const norm = normalizePosix(rawRoot), joined = joinPosix(dirOf(configPath), norm.path);
                        state = norm.escapes || joined === ".." || joined.startsWith("../") ? makeLimit("parse-error", `${configPath} root "${rawRoot}" escapes snapshot`) : { limited: false, root: joined };
                    }
                }
                catch (error) {
                    const line = error.lineNumber;
                    state = makeLimit("parse-error", error instanceof Error ? error.message : String(error), false, typeof line === "number" ? line : undefined);
                }
        }
        if (state !== undefined)
            configCache.set(configPath, state);
        return state;
    };
    const resolveRoot = (filePath) => {
        if (explicitRoot !== undefined) {
            const norm = normalizePosix(explicitRoot);
            return norm.escapes ? { limited: true, uncapturedConfig: false, limit: { filePath, kind: "parse-error", families: ["imports", "site:import"], detail: `Explicit WESL root "${explicitRoot}" escapes snapshot` } } : { limited: false, root: norm.path };
        }
        for (let dir = dirOf(filePath);;) {
            const found = loadManifest(dir ? `${dir}/wesl.toml` : "wesl.toml");
            if (found !== undefined)
                return found;
            if (dir === "")
                return { limited: false, root: undefined };
            dir = dirOf(dir);
        }
    };
    const resolve = (filePath, source) => {
        const { items: scanned, uses } = scanImports(source), rootState = resolveRoot(filePath), imports = [], limits = [];
        if (rootState.limited && (!rootState.uncapturedConfig || /\.wesl$/iu.test(filePath) || scanned.some((item) => item.kind === "leaf" && item.segments[0] === "package")))
            limits.push(rootState.limit);
        const failUnresolved = (line, column, detail) => {
            limits.push({ filePath, line, column, kind: "unresolved-import", families: ["imports", "site:import"], detail }, { filePath, line, column, kind: "not-collected", families: ["imports"], detail });
            return { resolution: "unresolved" };
        };
        const resolveFromBase = (baseDir, rest, allowParent, minDir, item) => {
            const { line, column } = item;
            const targetSegments = rest.at(-1) === "*" ? rest.slice(0, -1) : rest;
            const stems = [];
            for (let len = targetSegments.length; len >= 1; len--)
                stems.push(joinPosix(baseDir, ...targetSegments.slice(0, len)));
            if (allowParent && rest.length >= 1 && baseDir !== minDir && baseDir !== "")
                stems.push(baseDir);
            // Only a direct use names an item in the parent. Qualified and unused imports keep the full module path.
            if (uses.get(localName(item)) === "item" && stems.length > 1)
                [stems[0], stems[1]] = [stems[1], stems[0]];
            for (const stem of stems)
                for (const ext of [".wesl", ".wgsl"]) {
                    const candidate = shaderPaths.get(`${stem}${ext}`);
                    if (candidate === undefined)
                        continue;
                    if (captured.has(candidate))
                        return { resolution: "local", targetFile: candidate };
                    limits.push({ filePath, line, column, targetFile: candidate, kind: "uncaptured", families: ["imports"], detail: `WESL import target ${candidate} was not captured (${uncapturedFiles.get(candidate)?.reason ?? "not-captured"})` });
                    return { resolution: "uncaptured", targetFile: candidate };
                }
            const firstTarget = targetSegments.length > 0 ? joinPosix(baseDir, targetSegments[0]) : baseDir, fullTarget = joinPosix(baseDir, ...targetSegments);
            const hitDir = uncapturedDirs.find((dir) => dir === "" || firstTarget === dir || firstTarget.startsWith(`${dir}/`) || fullTarget === dir || fullTarget.startsWith(`${dir}/`));
            if (hitDir !== undefined) {
                limits.push({ filePath, line, column, kind: "uncaptured", families: ["imports"], detail: `WESL import target under ${hitDir || "."} was not captured` });
                return { resolution: "unresolved" };
            }
            return failUnresolved(line, column, "WESL import target could not be resolved in snapshot");
        };
        for (const item of scanned) {
            if (item.kind === "malformed") {
                limits.push({ filePath, line: item.line, column: item.column, kind: "parse-error", families: ["imports", "site:import"], detail: item.detail });
                imports.push({ filePath, line: item.line, column: item.column, endLine: item.endLine, endColumn: item.endColumn, statementLine: item.statementLine, statementColumn: item.statementColumn, specifier: item.specifier, targetPath: "", resolution: "unparsed", detail: item.detail });
                continue;
            }
            const targetPath = item.segments.join("::"), specifier = item.alias === undefined ? targetPath : `${targetPath} as ${item.alias}`, [head] = item.segments;
            let resolved;
            if (head === "package")
                resolved = rootState.limited ? { resolution: "unresolved" } : rootState.root === undefined ? failUnresolved(item.line, item.column, "WESL package:: import has no configured package root") : resolveFromBase(rootState.root, item.segments.slice(1), false, rootState.root, item);
            else if (head === "super") {
                let superCount = 0;
                while (superCount < item.segments.length && item.segments[superCount] === "super")
                    superCount++;
                const minDir = !rootState.limited && rootState.root !== undefined && (rootState.root === "" || filePath.startsWith(`${rootState.root}/`)) ? rootState.root : "";
                let dir = dirOf(filePath), escaped = false;
                for (let step = 0; step < superCount - 1; step++) {
                    if (dir === minDir || dir === "") {
                        escaped = true;
                        break;
                    }
                    dir = dirOf(dir);
                }
                resolved = escaped ? failUnresolved(item.line, item.column, "WESL super:: import escapes package root") : resolveFromBase(dir, item.segments.slice(superCount), true, minDir, item);
            }
            else if (head === "self") {
                const stem = filePath.replace(/\.(?:wesl|wgsl)$/iu, ""), rest = item.segments.slice(1);
                resolved = rest.length === 0 ? { resolution: "local", targetFile: filePath } : resolveFromBase(stem, rest, false, stem, item);
            }
            else
                resolved = failUnresolved(item.line, item.column, `External WESL package "${head ?? ""}" is not resolved locally`);
            imports.push({ filePath, line: item.line, column: item.column, endLine: item.endLine, endColumn: item.endColumn, statementLine: item.statementLine, statementColumn: item.statementColumn, specifier, targetPath, resolution: resolved.resolution, ...(resolved.targetFile === undefined ? {} : { targetFile: resolved.targetFile }) });
        }
        return { imports, limits, root: rootState.limited ? undefined : rootState.root };
    };
    return { resolve, shaderPaths };
};
exports.createWeslContext = createWeslContext;
