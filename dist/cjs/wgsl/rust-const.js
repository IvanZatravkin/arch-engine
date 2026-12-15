"use strict";
/** Purpose: Read inert Rust string constants used as captured WGSL fragments. */
Object.defineProperty(exports, "__esModule", { value: true });
exports.extractRustStringConst = void 0;
const stringEscapes = { "0": "\0", "\\": "\\", "\"": "\"", "'": "'", n: "\n", r: "\r", t: "\t" };
const skipTrivia = (source, start) => {
    let index = start;
    while (index < source.length) {
        if (/\s/u.test(source[index]))
            index++;
        else if (source.startsWith("//", index)) {
            const end = source.indexOf("\n", index + 2);
            index = end < 0 ? source.length : end + 1;
        }
        else if (source.startsWith("/*", index)) {
            let depth = 1;
            index += 2;
            while (index < source.length && depth > 0) {
                if (source.startsWith("/*", index)) {
                    depth++;
                    index += 2;
                }
                else if (source.startsWith("*/", index)) {
                    depth--;
                    index += 2;
                }
                else
                    index++;
            }
        }
        else
            break;
    }
    return index;
};
const literalAt = (source, start) => {
    const raw = /^r(#+)?"([\s\S]*?)"\1/u.exec(source.slice(start));
    if (raw !== null)
        return { text: raw[2], end: start + raw[0].length };
    if (source[start] !== "\"")
        return { reason: "value is not a string literal" };
    let index = start + 1;
    let text = "";
    while (index < source.length) {
        const character = source[index++];
        if (character === "\"")
            return { text, end: index };
        if (character !== "\\") {
            text += character;
            continue;
        }
        const escape = source[index++];
        if (escape === undefined)
            break;
        if (escape in stringEscapes) {
            text += stringEscapes[escape];
            continue;
        }
        if (escape === "\n" || (escape === "\r" && source[index] === "\n")) {
            if (escape === "\r")
                index++;
            while (source[index] === " " || source[index] === "\t")
                index++;
            continue;
        }
        if (escape === "x") {
            const hex = source.slice(index, index + 2);
            const value = /^[\da-fA-F]{2}$/u.test(hex) ? Number.parseInt(hex, 16) : 128;
            if (value > 0x7f)
                return { reason: "Rust string escape is not a Unicode scalar" };
            text += String.fromCharCode(value);
            index += 2;
            continue;
        }
        if (escape === "u" && source[index] === "{") {
            const close = source.indexOf("}", index + 1);
            if (close < 0)
                return { reason: "unterminated Rust Unicode escape" };
            const digits = source.slice(index + 1, close).replace(/_/gu, "");
            const value = /^[\da-fA-F]{1,6}$/u.test(digits) ? Number.parseInt(digits, 16) : 0x110000;
            if (value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff))
                return { reason: "invalid Rust Unicode escape" };
            text += String.fromCodePoint(value);
            index = close + 1;
            continue;
        }
        return { reason: `unsupported Rust string escape \\${escape}` };
    }
    return { reason: "unterminated string literal" };
};
/** Extract exactly one literal `const NAME: &str = ...;` without evaluating Rust. */
const extractRustStringConst = (source, name) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(name))
        return { reason: "invalid Rust constant name" };
    const pattern = new RegExp(`const\\s+${name}\\s*:\\s*&(?:'[\\w]+\\s+)?str\\s*=`, "uy");
    const matches = [];
    for (let index = 0; index < source.length;) {
        if (source.startsWith("//", index) || source.startsWith("/*", index)) {
            index = skipTrivia(source, index);
            continue;
        }
        if (source[index] === "\"") {
            let end = index + 1;
            while (end < source.length && source[end] !== "\"") {
                if (source[end] === "\\")
                    end++;
                end++;
            }
            index = Math.min(source.length, end + 1);
            continue;
        }
        if (source[index] === "r" && (index === 0 || !/[\w]/u.test(source[index - 1]))) {
            const raw = /^r(#+)?"[\s\S]*?"\1/u.exec(source.slice(index));
            if (raw !== null) {
                index += raw[0].length;
                continue;
            }
        }
        if ((index === 0 || !/[\w]/u.test(source[index - 1])) && source.startsWith("const", index)) {
            pattern.lastIndex = index;
            const match = pattern.exec(source);
            if (match !== null) {
                const value = skipTrivia(source, pattern.lastIndex);
                const parsed = literalAt(source, value);
                if ("reason" in parsed)
                    matches.push(parsed);
                else {
                    const end = skipTrivia(source, parsed.end);
                    matches.push(source[end] === ";" ? { text: parsed.text } : { reason: "string constant must end with ';'" });
                    index = parsed.end;
                    continue;
                }
            }
        }
        index++;
    }
    if (matches.length !== 1)
        return { reason: matches.length === 0 ? `Rust string const ${name} was not found` : `Rust string const ${name} has multiple definitions` };
    return matches[0];
};
exports.extractRustStringConst = extractRustStringConst;
