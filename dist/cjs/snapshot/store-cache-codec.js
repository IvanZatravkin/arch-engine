"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.readJsonFromGzipBuffer = exports.writeJsonToGzipFile = void 0;
/** Purpose: Stream-encode and decode gzipped JSON store payloads without crossing V8's string length limit. */
const node_fs_1 = __importDefault(require("node:fs"));
const node_zlib_1 = __importDefault(require("node:zlib"));
const WRITE_CHUNK_BYTES = 4 * 1024 * 1024;
const WRITE_BATCH_ITEMS = 256;
const FAST_PARSE_LIMIT = 256 * 1024 * 1024;
const PARSE_SPAN_LIMIT = 8 * 1024 * 1024;
const MAX_GUNZIP_BYTES = 2 * 1024 * 1024 * 1024;
const isLargeContainer = (value) => {
    if (typeof value !== "object" || value === null)
        return false;
    if (Array.isArray(value))
        return value.length > 64 || value.some(isLargeContainer);
    return Object.values(value).some((entry) => Array.isArray(entry) && (entry.length > 64 || entry.some(isLargeContainer)));
};
/** Write `value` as standard gzipped JSON in bounded chunks so large payloads never build one >512 MiB string. */
const writeJsonToGzipFile = (filePath, value) => {
    const fd = node_fs_1.default.openSync(filePath, "w");
    const pending = [];
    let pendingBytes = 0;
    const flush = () => {
        if (pendingBytes === 0)
            return;
        node_fs_1.default.writeSync(fd, node_zlib_1.default.gzipSync(Buffer.concat(pending, pendingBytes)));
        pending.length = 0;
        pendingBytes = 0;
    };
    const writeText = (text) => {
        if (text.length === 0)
            return;
        const chunk = Buffer.from(text, "utf8");
        pending.push(chunk);
        pendingBytes += chunk.length;
        if (pendingBytes >= WRITE_CHUNK_BYTES)
            flush();
    };
    const writeValue = (item) => {
        if (item === null || typeof item !== "object") {
            writeText(JSON.stringify(item) ?? "null");
            return;
        }
        if (Array.isArray(item)) {
            writeText("[");
            if (item.length > 64 && !item.some(isLargeContainer)) {
                for (let index = 0; index < item.length; index += WRITE_BATCH_ITEMS) {
                    if (index > 0)
                        writeText(",");
                    writeText(JSON.stringify(item.slice(index, index + WRITE_BATCH_ITEMS)).slice(1, -1));
                }
            }
            else {
                for (let index = 0; index < item.length; index += 1) {
                    if (index > 0)
                        writeText(",");
                    writeValue(item[index]);
                }
            }
            writeText("]");
            return;
        }
        const record = item;
        writeText("{");
        let first = true;
        for (const key of Object.keys(record)) {
            const entry = record[key];
            if (entry === undefined)
                continue;
            if (!first)
                writeText(",");
            first = false;
            writeText(`${JSON.stringify(key)}:`);
            writeValue(entry);
        }
        writeText("}");
    };
    try {
        writeValue(value);
        flush();
    }
    finally {
        node_fs_1.default.closeSync(fd);
    }
};
exports.writeJsonToGzipFile = writeJsonToGzipFile;
const skipWhitespace = (buf, pos, end) => {
    let cursor = pos;
    while (cursor < end) {
        const byte = buf[cursor];
        if (byte !== 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d)
            break;
        cursor += 1;
    }
    return cursor;
};
const scanValueEnd = (buf, start, limit) => {
    const first = buf[start];
    if (first === 0x22) {
        let escaped = false;
        for (let pos = start + 1; pos < limit; pos += 1) {
            const byte = buf[pos];
            if (escaped) {
                escaped = false;
                continue;
            }
            if (byte === 0x5c) {
                escaped = true;
                continue;
            }
            if (byte === 0x22)
                return pos + 1;
        }
        throw new SyntaxError("Unterminated JSON string");
    }
    if (first === 0x7b || first === 0x5b) {
        let depth = 0;
        let inString = false;
        let escaped = false;
        for (let pos = start; pos < limit; pos += 1) {
            const byte = buf[pos];
            if (inString) {
                if (escaped)
                    escaped = false;
                else if (byte === 0x5c)
                    escaped = true;
                else if (byte === 0x22)
                    inString = false;
                continue;
            }
            if (byte === 0x22)
                inString = true;
            else if (byte === 0x7b || byte === 0x5b)
                depth += 1;
            else if (byte === 0x7d || byte === 0x5d) {
                depth -= 1;
                if (depth === 0)
                    return pos + 1;
            }
        }
        throw new SyntaxError("Unterminated JSON container");
    }
    let pos = start;
    while (pos < limit) {
        const byte = buf[pos];
        if (byte === 0x2c || byte === 0x7d || byte === 0x5d || byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d)
            break;
        pos += 1;
    }
    return pos;
};
const parseSpan = (buf, start, end) => {
    if (end - start <= PARSE_SPAN_LIMIT || (buf[start] !== 0x7b && buf[start] !== 0x5b)) {
        return JSON.parse(buf.subarray(start, end).toString("utf8"));
    }
    if (buf[start] === 0x7b) {
        const result = {};
        let pos = skipWhitespace(buf, start + 1, end);
        if (buf[pos] === 0x7d) {
            if (skipWhitespace(buf, pos + 1, end) !== end)
                throw new SyntaxError("Unexpected trailing content in JSON object");
            return result;
        }
        while (pos < end) {
            const keyEnd = scanValueEnd(buf, pos, end);
            const key = JSON.parse(buf.subarray(pos, keyEnd).toString("utf8"));
            if (typeof key !== "string")
                throw new SyntaxError("Expected string key in JSON object");
            pos = skipWhitespace(buf, keyEnd, end);
            if (buf[pos] !== 0x3a)
                throw new SyntaxError("Expected ':' in JSON object");
            pos = skipWhitespace(buf, pos + 1, end);
            const valEnd = scanValueEnd(buf, pos, end);
            if (valEnd === pos)
                throw new SyntaxError("Expected value in JSON object");
            Object.defineProperty(result, key, {
                configurable: true,
                enumerable: true,
                value: parseSpan(buf, pos, valEnd),
                writable: true,
            });
            pos = skipWhitespace(buf, valEnd, end);
            if (buf[pos] === 0x2c) {
                pos = skipWhitespace(buf, pos + 1, end);
                if (buf[pos] === 0x7d)
                    throw new SyntaxError("Unexpected trailing comma in JSON object");
            }
            else if (buf[pos] === 0x7d) {
                if (skipWhitespace(buf, pos + 1, end) !== end)
                    throw new SyntaxError("Unexpected trailing content in JSON object");
                return result;
            }
            else {
                throw new SyntaxError("Expected ',' or '}' in JSON object");
            }
        }
        throw new SyntaxError("Unterminated JSON object");
    }
    const items = [];
    let pos = skipWhitespace(buf, start + 1, end);
    if (buf[pos] === 0x5d) {
        if (skipWhitespace(buf, pos + 1, end) !== end)
            throw new SyntaxError("Unexpected trailing content in JSON array");
        return items;
    }
    let batchStart = pos;
    let batchLastEnd = pos;
    const flushBatch = () => {
        if (batchLastEnd <= batchStart)
            return;
        const chunk = JSON.parse(`[${buf.subarray(batchStart, batchLastEnd).toString("utf8")}]`);
        for (const element of chunk)
            items.push(element);
    };
    while (pos < end) {
        const elemStart = pos;
        const elemEnd = scanValueEnd(buf, elemStart, end);
        if (elemEnd === elemStart)
            throw new SyntaxError("Expected value in JSON array");
        if (elemEnd - elemStart > PARSE_SPAN_LIMIT) {
            flushBatch();
            items.push(parseSpan(buf, elemStart, elemEnd));
            batchStart = elemEnd;
            batchLastEnd = elemEnd;
        }
        else {
            if (elemEnd - batchStart > PARSE_SPAN_LIMIT && batchLastEnd > batchStart) {
                flushBatch();
                batchStart = elemStart;
            }
            batchLastEnd = elemEnd;
        }
        pos = skipWhitespace(buf, elemEnd, end);
        if (buf[pos] === 0x2c) {
            pos = skipWhitespace(buf, pos + 1, end);
            if (buf[pos] === 0x5d)
                throw new SyntaxError("Unexpected trailing comma in JSON array");
            if (elemEnd - elemStart > PARSE_SPAN_LIMIT) {
                batchStart = pos;
                batchLastEnd = pos;
            }
            continue;
        }
        if (buf[pos] === 0x5d) {
            if (skipWhitespace(buf, pos + 1, end) !== end)
                throw new SyntaxError("Unexpected trailing content in JSON array");
            flushBatch();
            return items;
        }
        throw new SyntaxError("Expected ',' or ']' in JSON array");
    }
    throw new SyntaxError("Unterminated JSON array");
};
/** Decompress and parse a gzipped JSON buffer, chunking arrays when the JSON exceeds V8's fast string threshold. */
const readJsonFromGzipBuffer = (compressed) => {
    const buf = node_zlib_1.default.gunzipSync(compressed, { maxOutputLength: MAX_GUNZIP_BYTES });
    if (buf.length <= FAST_PARSE_LIMIT)
        return JSON.parse(buf.toString("utf8"));
    const start = skipWhitespace(buf, 0, buf.length);
    if (start >= buf.length)
        throw new SyntaxError("Unexpected end of JSON input");
    const end = scanValueEnd(buf, start, buf.length);
    if (skipWhitespace(buf, end, buf.length) !== buf.length)
        throw new SyntaxError("Unexpected non-whitespace character after JSON data");
    return parseSpan(buf, start, end);
};
exports.readJsonFromGzipBuffer = readJsonFromGzipBuffer;
