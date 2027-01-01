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
exports.unavailable = unavailable;
exports.declaredSignature = declaredSignature;
/** Purpose: Preserve the authored contract without implementation bodies or non-public members. */
const astNs = __importStar(require("typescript7/ast"));
const declarations_1 = require("./declarations");
const { SyntaxKind, isClassLikeDeclaration, isClassStaticBlockDeclaration, isConstructorDeclaration, isFunctionLikeDeclaration, isMethodDeclaration, isPrivateIdentifier, isPropertyDeclaration, isSemicolonClassElement, } = astNs;
const { PrivateKeyword, ProtectedKeyword, QuestionToken } = SyntaxKind;
function sourceText(node) {
    const source = node.getSourceFile();
    const end = isFunctionLikeDeclaration(node) && node.body ? node.body.getStart(source) : node.end;
    return source.text.slice(node.getStart(source), end).trim();
}
function unavailable(node, session, detail) {
    const declaredSource = sourceText(node);
    return {
        signature: `[Signature unavailable; declared source only] ${declaredSource}`,
        evidence: { location: session.positionOf(node), declaredSource, basis: "compiler", status: "unavailable", detail },
    };
}
const isHidden = (node) => {
    const name = (0, declarations_1.nameNode)(node);
    return Boolean(name && isPrivateIdentifier(name) || node.getModifiers()?.some(({ kind }) => kind === PrivateKeyword || kind === ProtectedKeyword));
};
function publicMember(member, rendered) {
    if (isHidden(member) || isClassStaticBlockDeclaration(member) || isSemicolonClassElement(member))
        return undefined;
    if (isConstructorDeclaration(member)) {
        const parameters = member.parameters.filter((param) => !isHidden(param)).map((param) => param.getText());
        return `constructor(${parameters.join(", ")})`;
    }
    const text = rendered.get(member)?.signature;
    const name = (0, declarations_1.nameNode)(member);
    if (text && name) {
        const optional = (isPropertyDeclaration(member) || isMethodDeclaration(member)) &&
            member.postfixToken?.kind === QuestionToken;
        const head = member.getSourceFile().text.slice(member.getStart(), name.end);
        return `${head}${optional ? "?" : ""}: ${text}`;
    }
    if (isPropertyDeclaration(member) && member.initializer) {
        return member.getSourceFile().text.slice(member.getStart(), member.initializer.getStart()).replace(/\s*=\s*$/u, "");
    }
    return sourceText(member).replace(/\s*;$/u, "");
}
function declaredSignature(node, session, rendered) {
    const location = session.positionOf(node);
    let signature = sourceText(node);
    if (isClassLikeDeclaration(node)) {
        const header = node.getSourceFile().text.slice(node.getStart(), node.members.pos).replace(/\{\s*$/u, "").trim();
        const members = node.members.flatMap((member) => publicMember(member, rendered) ?? []);
        signature = members.length ? `${header} { ${members.join("; ")} }` : `${header} {}`;
        const missing = node.members.find((member) => !isHidden(member) &&
            rendered.get(member)?.evidence.status === "unavailable");
        if (missing) {
            return {
                signature,
                evidence: { location, basis: "declared", status: "unavailable", detail: `Unavailable member signature at ${missing.getStart()}.` },
            };
        }
    }
    return { signature, evidence: { location, basis: "declared", status: "available" } };
}
