"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.collectSignatureEvidence = exports.declaredSignature = exports.renderSignature = void 0;
/** Purpose: Render compiler and declared signature evidence with recoverable fallbacks. */
const ts_morph_1 = require("ts-morph");
const content_evidence_1 = require("./content-evidence");
const locationOf = (node, file) => {
    const source = node.getSourceFile();
    const start = node.getStart(source);
    const end = node.getEnd();
    const first = source.getLineAndCharacterOfPosition(start);
    const last = source.getLineAndCharacterOfPosition(end);
    return {
        column: first.character + 1,
        end,
        endColumn: last.character + 1,
        endLine: last.line + 1,
        file,
        line: first.line + 1,
        start,
    };
};
const declaredSource = (node) => {
    const source = node.getSourceFile();
    if (ts_morph_1.ts.isFunctionLike(node) && "body" in node && node.body) {
        return source.text.slice(node.getStart(source), node.body.getStart(source)).trimEnd();
    }
    return node.getText(source);
};
const unavailable = (node, file, detail) => {
    const source = declaredSource(node);
    return {
        evidence: {
            basis: "compiler",
            declaredSource: source,
            detail,
            location: locationOf(node, file),
            status: "unavailable",
        },
        signature: `[Signature unavailable; declared source only] ${source}`,
    };
};
const recoverable = (error) => error instanceof RangeError;
const readText = (value) => (typeof value === "string" ? value.trim() : "");
const hasBody = (node) => "body" in node && node.body !== undefined;
/** An implementation shares its name with overload signatures, and its type covers the whole overload set. */
const isOverloadImplementation = (node, checker) => {
    if (!hasBody(node))
        return false;
    const name = ts_morph_1.ts.getNameOfDeclaration(node);
    const symbol = name === undefined ? undefined : checker.getSymbolAtLocation(name);
    return symbol?.declarations?.some((declaration) => declaration !== node && ts_morph_1.ts.isFunctionLike(declaration) && !hasBody(declaration)) ?? false;
};
/** Function-type text for a signature the declaration printer cannot build, such as one mentioning `[]`. */
const functionTypeText = (node, checker) => {
    if (isOverloadImplementation(node, checker))
        return "";
    return readText(checker.typeToString(checker.getTypeAtLocation(node), node, ts_morph_1.ts.TypeFormatFlags.NoTruncation));
};
const isNonPublicMember = (member) => {
    const name = ts_morph_1.ts.getNameOfDeclaration(member);
    return ((ts_morph_1.ts.getCombinedModifierFlags(member) & (ts_morph_1.ts.ModifierFlags.Private | ts_morph_1.ts.ModifierFlags.Protected)) !== 0 ||
        (name !== undefined && ts_morph_1.ts.isPrivateIdentifier(name)));
};
const stripTrailing = (text) => text.replace(/\s*[=;]\s*$/, "").trim();
/** A member's modifiers and name, with `?` when optional; the type is appended after it. */
const memberHead = (member, source) => {
    const name = ts_morph_1.ts.getNameOfDeclaration(member);
    const start = member.getStart(source);
    const optional = (ts_morph_1.ts.isMethodDeclaration(member) || ts_morph_1.ts.isPropertyDeclaration(member)) && member.questionToken !== undefined;
    return `${name === undefined ? "" : source.text.slice(start, name.getEnd())}${optional ? "?" : ""}`;
};
/**
 * One public member, without bodies or initializers; undefined when the member is not part of the contract.
 * With a checker, methods, accessors and properties carry their compiler type, so an inferred change is a contract change.
 */
const memberText = (member, source, checker) => {
    if (isNonPublicMember(member) || ts_morph_1.ts.isClassStaticBlockDeclaration(member))
        return undefined;
    if (ts_morph_1.ts.isConstructorDeclaration(member)) {
        const parameters = member.parameters
            .filter((parameter) => (ts_morph_1.ts.getCombinedModifierFlags(parameter) & (ts_morph_1.ts.ModifierFlags.Private | ts_morph_1.ts.ModifierFlags.Protected)) === 0)
            .map((parameter) => parameter.getText(source));
        return `constructor(${parameters.join(", ")})`;
    }
    if (checker !== undefined && (ts_morph_1.ts.isMethodDeclaration(member) || ts_morph_1.ts.isGetAccessorDeclaration(member) || ts_morph_1.ts.isSetAccessorDeclaration(member))) {
        return `${memberHead(member, source)}: ${(0, exports.renderSignature)(member, checker, source.fileName).signature}`;
    }
    if (ts_morph_1.ts.isPropertyDeclaration(member)) {
        if (checker !== undefined) {
            const type = member.type?.getText(source) ?? checker.typeToString(checker.getTypeAtLocation(member), member, ts_morph_1.ts.TypeFormatFlags.NoTruncation);
            return `${memberHead(member, source)}: ${type}`;
        }
        const end = member.initializer === undefined ? member.end : member.initializer.getStart(source);
        return stripTrailing(source.text.slice(member.getStart(source), end)) || undefined;
    }
    return stripTrailing(declaredSource(member)) || undefined;
};
/** Class header plus its public members, so editing a private member does not change the contract. */
const classSignature = (node, checker) => {
    const source = node.getSourceFile();
    const header = source.text.slice(node.getStart(source), node.members.pos).replace(/\{\s*$/, "").trim();
    const members = node.members.flatMap((member) => memberText(member, source, checker) ?? []);
    return members.length === 0 ? `${header} {}` : `${header} { ${members.join("; ")} }`;
};
/** Render one compiler signature, retaining its source declaration when the compiler cannot render it. */
const renderSignature = (node, checker, file, print = content_evidence_1.printNode) => {
    const signature = checker.getSignatureFromDeclaration(node);
    if (signature === undefined)
        return unavailable(node, file, "Compiler returned no signature.");
    let detail;
    try {
        const declaration = checker.signatureToSignatureDeclaration(signature, ts_morph_1.ts.SyntaxKind.FunctionType, node, undefined);
        if (declaration !== undefined) {
            const text = readText(print(declaration, node.getSourceFile()));
            if (text) {
                return {
                    evidence: { basis: "compiler", location: locationOf(node, file), status: "available" },
                    signature: text,
                };
            }
            detail = "Printer returned no signature.";
        }
        else {
            detail = "Compiler returned no signature declaration.";
            const functionType = functionTypeText(node, checker);
            if (functionType) {
                return {
                    evidence: { basis: "compiler", location: locationOf(node, file), status: "available" },
                    signature: functionType,
                };
            }
        }
    }
    catch (error) {
        if (!recoverable(error))
            throw error;
        detail = `${error.name}: ${error.message}`;
    }
    try {
        const text = readText(checker.signatureToString(signature, node, ts_morph_1.ts.TypeFormatFlags.NoTruncation));
        if (text) {
            return {
                evidence: { basis: "compiler", location: locationOf(node, file), status: "available" },
                signature: text,
            };
        }
        detail = `${detail}; type formatter returned no signature`;
    }
    catch (error) {
        if (!recoverable(error))
            throw error;
        detail = `${detail}; ${error.name}: ${error.message}`;
    }
    return unavailable(node, file, detail ?? "Compiler returned no signature.");
};
exports.renderSignature = renderSignature;
/**
 * Record source-authored declaration text; classes keep only their public members. Without a checker the text is
 * body-free source; with one, public members carry their inferred types.
 */
const declaredSignature = (node, file, checker) => ({
    evidence: { basis: "declared", location: locationOf(node, file), status: "available" },
    signature: ts_morph_1.ts.isClassLike(node) ? classSignature(node, checker) : declaredSource(node),
});
exports.declaredSignature = declaredSignature;
/** Collect nullable export-safe signature and evidence while preserving declared source on unavailable. */
const collectSignatureEvidence = (node, checker, fileOrOptions) => {
    const options = typeof fileOrOptions === "string" ? { file: fileOrOptions } : fileOrOptions;
    const file = options?.file ?? node.getSourceFile().fileName;
    const rendered = ts_morph_1.ts.isFunctionLike(node)
        ? (0, exports.renderSignature)(node, checker, file, options?.print)
        : (0, exports.declaredSignature)(node, file, checker);
    return {
        signature: rendered.evidence.status === "unavailable" ? null : rendered.signature,
        signatureEvidence: rendered.evidence,
    };
};
exports.collectSignatureEvidence = collectSignatureEvidence;
