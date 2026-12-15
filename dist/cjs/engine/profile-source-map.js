"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.resolveDirectProfileSource = exports.resolveProfileSource = exports.profileMapLocation = exports.parseProfileSourceMap = void 0;
/** Flat source-map v3 parsing and captured-path resolution; this module never reads files. */
const node_url_1 = require("node:url");
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const vlq = (text, start) => {
    let value = 0, shift = 0, index = start, more;
    do {
        const digit = alphabet.indexOf(text[index++] ?? "");
        if (digit < 0)
            throw new Error("Invalid source-map VLQ");
        more = Boolean(digit & 32);
        value |= (digit & 31) << shift;
        shift += 5;
        if (shift > 30)
            throw new Error("Source-map VLQ is too large");
    } while (more && index <= text.length);
    if (more)
        throw new Error("Truncated source-map VLQ");
    const negative = value & 1;
    return [negative ? -(value >> 1) : value >> 1, index];
};
const parseProfileSourceMap = (text) => {
    const json = JSON.parse(text);
    if (!json || typeof json !== "object" || Array.isArray(json))
        throw new Error("Source map must be an object");
    const map = json;
    if (map.version !== 3 || !Array.isArray(map.sources) || !map.sources.every((v) => typeof v === "string") ||
        (map.names !== undefined && (!Array.isArray(map.names) || !map.names.every((v) => typeof v === "string"))) || typeof map.mappings !== "string") {
        throw new Error("Unsupported or malformed source map");
    }
    if (map.sourcesContent !== undefined && (!Array.isArray(map.sourcesContent) || !map.sourcesContent.every((v) => v === null || typeof v === "string"))) {
        throw new Error("Malformed source-map sourcesContent");
    }
    const sources = map.sources, names = map.names ?? [];
    let source = 0, line = 0, column = 0, name = 0;
    const lines = map.mappings.split(";").map((encoded) => {
        let generated = 0, i = 0;
        const segments = [];
        while (i < encoded.length) {
            if (encoded[i] === ",")
                throw new Error("Empty source-map segment");
            const fields = [];
            while (i < encoded.length && encoded[i] !== ",") {
                const [n, next] = vlq(encoded, i);
                fields.push(n);
                i = next;
            }
            if (fields[0] < 0)
                throw new Error("Source-map columns are out of order");
            generated += fields[0];
            if (i < encoded.length && ++i === encoded.length)
                throw new Error("Empty source-map segment");
            if (fields.length === 1)
                segments.push({ generatedColumn: generated, source: -1, line: -1, column: -1 });
            else if (fields.length === 4 || fields.length === 5) {
                source += fields[1];
                line += fields[2];
                column += fields[3];
                if (source < 0 || source >= sources.length || line < 0 || column < 0)
                    throw new Error("Invalid source-map position");
                let segment = { generatedColumn: generated, source, line, column };
                if (fields.length === 5) {
                    name += fields[4];
                    if (name < 0 || name >= names.length)
                        throw new Error("Invalid source-map name");
                    segment = { ...segment, name };
                }
                segments.push(segment);
            }
            else
                throw new Error("Malformed source-map segment");
        }
        return segments;
    });
    return { sources, names, ...(typeof map.sourceRoot === "string" ? { sourceRoot: map.sourceRoot } : {}), ...(map.sourcesContent ? { sourcesContent: map.sourcesContent } : {}), lines };
};
exports.parseProfileSourceMap = parseProfileSourceMap;
const profileMapLocation = (map, line0, column0) => {
    const segments = map.lines[line0];
    if (!segments)
        return;
    const segment = [...segments].reverse().find((part) => part.generatedColumn <= column0);
    if (!segment || segment.source < 0)
        return;
    const source = map.sources[segment.source];
    return source === undefined ? undefined : { source, sourceIndex: segment.source, line: segment.line + 1, column: segment.column, ...(segment.name === undefined ? {} : { name: map.names[segment.name] }) };
};
exports.profileMapLocation = profileMapLocation;
const normalize = (path) => path.replace(/[?#].*$/u, "").replace(/^file:\/\//iu, "").replace(/\\/gu, "/").replace(/^\.\//u, "").replace(/\/{2,}/gu, "/");
const resolveProfileSource = (raw, files, sourceRoot) => {
    const source = normalize(raw);
    if (!source || /^(?:node:|webpack:|https?:)/iu.test(source) || /(?:^|\/)node_modules\//u.test(source))
        return;
    if (files.has(source))
        return source;
    const root = sourceRoot ? normalize(sourceRoot).replace(/\/+$/u, "") : "";
    const rooted = root && source.startsWith(`${root}/`) ? source.slice(root.length + 1) : source;
    if (files.has(rooted))
        return rooted;
    const suffixes = [...files].filter((file) => rooted.endsWith(`/${file}`));
    const longest = Math.max(0, ...suffixes.map((file) => file.length));
    const best = suffixes.filter((file) => file.length === longest);
    return best.length === 1 ? best[0] : undefined;
};
exports.resolveProfileSource = resolveProfileSource;
const profilePath = (value) => value.replace(/\\/gu, "/").replace(/^\/(?=[a-z]:\/)/iu, "").replace(/^\.\//u, "");
const absoluteProfilePath = (value) => /^(?:\/|[a-z]:\/)/iu.test(value);
const resolveDirectProfileSource = (url, files, sourceRoot) => {
    let source = profilePath(url.replace(/[?#].*$/u, ""));
    if (/(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/iu.test(source))
        return;
    if (/^file:\/\//iu.test(source)) {
        try {
            const decoded = (0, node_url_1.fileURLToPath)(source, { windows: false });
            if (decoded.includes("\\"))
                return;
            source = profilePath(decoded);
        }
        catch {
            return;
        }
    }
    if (!source || source.startsWith("//") || /(?:^|\/)node_modules\//u.test(source))
        return;
    const absolute = absoluteProfilePath(source);
    if (!absolute && /^[a-z][a-z\d+.-]*:/iu.test(source))
        return;
    if (!absolute && files.has(source))
        return source;
    if (sourceRoot === undefined)
        return;
    const root = profilePath(sourceRoot);
    const directory = root.replace(/\/+$/u, "");
    if (absoluteProfilePath(root) || !absolute) {
        const prefix = `${directory}/`;
        if (!root || !source.startsWith(prefix))
            return;
        const relative = source.slice(prefix.length);
        return files.has(relative) ? relative : undefined;
    }
    if (!directory || directory.includes("/"))
        return;
    // Capture-kit can preserve the checkout basename in a capture made on another machine.
    const segments = source.split("/");
    const index = segments.indexOf(directory);
    if (index < 0 || index !== segments.lastIndexOf(directory))
        return;
    const relative = segments.slice(index + 1).join("/");
    return files.has(relative) ? relative : undefined;
};
exports.resolveDirectProfileSource = resolveDirectProfileSource;
