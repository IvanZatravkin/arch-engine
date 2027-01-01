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
exports.isTypeOnly = exports.isCallable = exports.functionValue = exports.nameOf = exports.nameNode = void 0;
exports.declarationKind = declarationKind;
exports.topLevel = topLevel;
exports.selected = selected;
exports.qualifiedName = qualifiedName;
exports.collectIndex = collectIndex;
exports.ownerOf = ownerOf;
/** Purpose: Index review identities and source syntax during one local preorder traversal. */
const astNs = __importStar(require("typescript7/ast"));
const ts7_session_1 = require("../ts7-session");
const { SyntaxKind, isArrowFunction, isBlock, isClassLikeDeclaration, isConstructorDeclaration, isEnumDeclaration, isEnumMember, isFunctionExpression, isFunctionLikeDeclaration, isIdentifier, isInterfaceDeclaration, isMethodSignatureDeclaration, isModuleBlock, isModuleDeclaration, isPropertyDeclaration, isPropertySignatureDeclaration, isSourceFile, isTypeAliasDeclaration, isVariableDeclaration, isVariableDeclarationList, isVariableStatement, } = astNs;
const { ClassDeclaration, ClassExpression, Constructor, EnumDeclaration, FunctionDeclaration, FunctionExpression, GetAccessor, Identifier, InterfaceDeclaration, JSTypeAliasDeclaration, JsxElement, JsxFragment, JsxSelfClosingElement, MethodDeclaration, MethodSignature, ModuleDeclaration, PropertyDeclaration, PropertySignature, SetAccessor, TypeAliasDeclaration, VariableDeclaration, } = SyntaxKind;
function declarationKind(node) {
    switch (node.kind) {
        case ClassDeclaration:
        case ClassExpression:
            return "class";
        case EnumDeclaration:
            return "enum";
        case FunctionDeclaration:
        case FunctionExpression:
            return "function";
        case InterfaceDeclaration:
            return "interface";
        case ModuleDeclaration:
            return "namespace";
        case TypeAliasDeclaration:
        case JSTypeAliasDeclaration:
            return "type";
        case MethodDeclaration:
        case MethodSignature:
            return "method";
        case Constructor:
            return "constructor";
        case GetAccessor:
        case SetAccessor:
        case PropertyDeclaration:
        case PropertySignature:
            return "property";
        case VariableDeclaration:
            return node.name.kind === Identifier ? "variable" : undefined;
        default:
            return undefined;
    }
}
const nameNode = (node) => "name" in node ? node.name : undefined;
exports.nameNode = nameNode;
const nameOf = (node) => isConstructorDeclaration(node) ? "constructor" : (0, exports.nameNode)(node)?.getText();
exports.nameOf = nameOf;
const functionValue = (node) => {
    if (!isVariableDeclaration(node) && !isPropertyDeclaration(node))
        return undefined;
    const value = node.initializer;
    return value && (isArrowFunction(value) || isFunctionExpression(value)) ? value : undefined;
};
exports.functionValue = functionValue;
const isCallable = (node) => isFunctionLikeDeclaration(node) || (0, exports.functionValue)(node) !== undefined;
exports.isCallable = isCallable;
const isTypeOnly = (node) => isInterfaceDeclaration(node) || isTypeAliasDeclaration(node) ||
    isMethodSignatureDeclaration(node) || isPropertySignatureDeclaration(node);
exports.isTypeOnly = isTypeOnly;
function topLevel(node) {
    if (isVariableDeclaration(node)) {
        return isVariableDeclarationList(node.parent) && isVariableStatement(node.parent.parent) &&
            isSourceFile(node.parent.parent.parent);
    }
    return isSourceFile(node.parent);
}
function selected(node, includeNested, includeSymbols, owners) {
    if (isEnumMember(node))
        return Boolean(includeSymbols && owners.has(node.parent));
    const kind = declarationKind(node);
    if (!kind)
        return false;
    if (kind === "constructor" || kind === "method" || kind === "property") {
        return Boolean(includeSymbols && owners.has(node.parent) &&
            (isClassLikeDeclaration(node.parent) || isInterfaceDeclaration(node.parent)));
    }
    return topLevel(node) || Boolean(includeNested && (kind === "function" || kind === "class"));
}
const nativeScope = (node, label) => {
    const pos = node.getSourceFile().getLineAndCharacterOfPosition(node.getStart());
    return `<${label}@${pos.line + 1}:${pos.character + 1}>`;
};
function scopeName(node, child, anonymousScope) {
    if (isFunctionLikeDeclaration(node)) {
        if (isVariableDeclaration(node.parent) && node.parent.initializer === node)
            return node.parent.name.getText();
        return (0, exports.nameOf)(node) ?? anonymousScope(node, "callback");
    }
    if (isClassLikeDeclaration(node) || isModuleDeclaration(node) ||
        isInterfaceDeclaration(node) || isEnumDeclaration(node)) {
        return (0, exports.nameOf)(node) ?? anonymousScope(node, "class");
    }
    if (isPropertySignatureDeclaration(node) || isPropertyDeclaration(node) ||
        isMethodSignatureDeclaration(node) || isTypeAliasDeclaration(node))
        return (0, exports.nameOf)(node);
    if (isBlock(node) && !isFunctionLikeDeclaration(node.parent))
        return anonymousScope(node, "block");
    if (isVariableDeclaration(node) && node.type === child && isIdentifier(node.name) &&
        isVariableDeclarationList(node.parent) && isVariableStatement(node.parent.parent) &&
        (isSourceFile(node.parent.parent.parent) || isModuleBlock(node.parent.parent.parent)))
        return node.name.text;
    return undefined;
}
function qualifiedName(node, name, anonymousScope = nativeScope) {
    if (topLevel(node))
        return name;
    const scopes = [scopeName(node, node, anonymousScope) ?? name];
    for (let child = node; child.parent && !isSourceFile(child.parent); child = child.parent) {
        const scope = scopeName(child.parent, child, anonymousScope);
        if (scope !== undefined)
            scopes.push(scope);
    }
    return scopes.reverse().join(".");
}
const indexes = new WeakMap();
function collectIndex(session, files) {
    const host = (0, ts7_session_1.hostForSession)(session);
    const cache = indexes.get(host) ?? new Map();
    const key = JSON.stringify(files);
    const prior = cache.get(key);
    if (prior)
        return prior;
    const nodes = [];
    const declarations = new Map();
    const refs = new WeakMap();
    const jsxOwners = new Set();
    const sources = files.map((file) => {
        const source = session.sourceFor(file);
        if (source === undefined)
            throw new Error(`Checked source is not loaded: ${file}`);
        const visit = (node) => {
            nodes.push(node);
            const kind = declarationKind(node);
            if (kind) {
                const name = (0, exports.nameOf)(node) ?? "default";
                const ref = { file, kind, name, qualifiedName: qualifiedName(node, name), start: node.getStart(source) };
                declarations.set(node, ref);
                refs.set(node, ref);
                const identifier = (0, exports.nameNode)(node);
                if (identifier)
                    refs.set(identifier, ref);
            }
            const nodeKind = node.kind;
            if (nodeKind === JsxElement || nodeKind === JsxSelfClosingElement || nodeKind === JsxFragment) {
                for (let current = node.parent; current && !isSourceFile(current); current = current.parent) {
                    if (declarations.has(current) && (0, exports.isCallable)(current))
                        jsxOwners.add(current);
                }
            }
            node.forEachChild(visit);
        };
        visit(source);
        return source;
    });
    const index = {
        sources, nodes, declarations, jsxOwners,
        declarationAt: (node) => typeof node === "object" && node !== null ? refs.get(node) : undefined,
    };
    cache.set(key, index);
    indexes.set(host, cache);
    return index;
}
function ownerOf(index, node, scope = "declaration") {
    for (let current = node.parent; current && !isSourceFile(current); current = current.parent) {
        if (scope === "module" && isTypeAliasDeclaration(current))
            continue;
        if (scope !== "declaration" && isVariableDeclaration(current) && !(0, exports.functionValue)(current) &&
            (scope === "module" || !topLevel(current)))
            continue;
        const ref = index.declarations.get(current);
        if (ref)
            return ref;
    }
    return undefined;
}
