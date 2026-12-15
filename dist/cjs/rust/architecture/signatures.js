"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.rustFunctionSignature = exports.normalizeFragment = void 0;
const stripComments = (value) => {
    const out = [];
    let index = 0;
    while (index < value.length) {
        const ch = value[index];
        if (ch === "\"") {
            out.push(ch);
            index += 1;
            while (index < value.length) {
                const current = value[index];
                out.push(current);
                index += 1;
                if (current === "\\") {
                    if (index < value.length) {
                        out.push(value[index]);
                        index += 1;
                    }
                }
                else if (current === "\"") {
                    break;
                }
            }
            continue;
        }
        if ((ch === "r" || ch === "b" || ch === "c") && (index === 0 || !/\w/u.test(value[index - 1]))) {
            const hashStart = ch === "r" ? index + 1 : value[index + 1] === "r" ? index + 2 : -1;
            if (hashStart !== -1) {
                let cursor = hashStart;
                while (value[cursor] === "#")
                    cursor += 1;
                if (value[cursor] === "\"") {
                    const closing = `"${"#".repeat(cursor - hashStart)}`;
                    const end = value.indexOf(closing, cursor + 1);
                    const stop = end === -1 ? value.length : end + closing.length;
                    out.push(value.slice(index, stop));
                    index = stop;
                    continue;
                }
            }
        }
        // Distinguish char literals ('x', '\'') from Rust lifetimes ('a, 'static) so lifetimes never swallow comments.
        if (ch === "'") {
            if (value[index + 1] === "\\") {
                let end = index + 2;
                if (end < value.length)
                    end += 1;
                while (end < value.length && value[end] !== "'" && value[end] !== "\n")
                    end += 1;
                if (value[end] === "'") {
                    out.push(value.slice(index, end + 1));
                    index = end + 1;
                    continue;
                }
            }
            else if (index + 2 < value.length && value[index + 1] !== "'" && value[index + 1] !== "\n" && value[index + 2] === "'") {
                out.push(value.slice(index, index + 3));
                index += 3;
                continue;
            }
        }
        if (ch === "/" && value[index + 1] === "/") {
            out.push(" ");
            index += 2;
            while (index < value.length && value[index] !== "\n")
                index += 1;
            continue;
        }
        if (ch === "/" && value[index + 1] === "*") {
            out.push(" ");
            index += 2;
            let depth = 1;
            while (index < value.length && depth > 0) {
                if (value[index] === "/" && value[index + 1] === "*") {
                    depth += 1;
                    index += 2;
                }
                else if (value[index] === "*" && value[index + 1] === "/") {
                    depth -= 1;
                    index += 2;
                }
                else {
                    index += 1;
                }
            }
            continue;
        }
        out.push(ch);
        index += 1;
    }
    return out.join("");
};
const normalizeFragment = (text) => stripComments(text)
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/\(\s+/gu, "(")
    .replace(/\s+\)/gu, ")")
    .replace(/\s+,/gu, ",")
    .replace(/,\s*(?![)\]>])/gu, ", ")
    .replace(/(?<!:)\s+:(?!:)/gu, ":")
    .replace(/(?<!:):(?!:)\s*/gu, ": ")
    .replace(/(?<=\S)<\s+/gu, "<")
    .replace(/,\s*>/gu, ">")
    .replace(/\s+>(?=$|\s*[,)>+])/gu, ">");
exports.normalizeFragment = normalizeFragment;
/** Returns a single-line `(params) -> Ret` or `(params)` syntactic signature for Rust function declarations. */
const rustFunctionSignature = (node) => {
    if (node.type !== "function_item" && node.type !== "function_signature_item")
        return undefined;
    const parameters = node.childForFieldName("parameters");
    if (parameters === null)
        return undefined;
    const cleanedParams = (0, exports.normalizeFragment)(parameters.text);
    const formattedParams = cleanedParams.startsWith("(") && cleanedParams.endsWith(")")
        ? `(${cleanedParams.slice(1, -1).replace(/,\s*$/u, "").trim()})`
        : cleanedParams;
    const returnType = node.childForFieldName("return_type");
    if (returnType === null)
        return formattedParams;
    const formattedReturn = (0, exports.normalizeFragment)(returnType.text);
    return formattedReturn === "" ? formattedParams : `${formattedParams} -> ${formattedReturn}`;
};
exports.rustFunctionSignature = rustFunctionSignature;
