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
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.comesFromPackage = exports.declarationsOf = exports.resolvedSymbol = exports.identityKey = exports.projectPath = void 0;
exports.primeSymbols = primeSymbols;
exports.identitiesOf = identitiesOf;
exports.comesFromPackageExport = comesFromPackageExport;
/** Purpose: Keep import provenance distinct from the declaration identity of the resolved binding. */
const node_path_1 = __importDefault(require("node:path"));
const astNs = __importStar(require("typescript7/ast"));
const { isClassDeclaration, isEnumDeclaration, isExportDeclaration, isExportSpecifier, isFunctionDeclaration, isImportClause, isImportDeclaration, isImportSpecifier, isInterfaceDeclaration, isPropertyAccessExpression, isStringLiteralLikeNode, isTypeAliasDeclaration, isVariableDeclaration, } = astNs;
const projectPath = (source, rootDirectory, session) => session?.dependencyPathOf(source) ?? node_path_1.default.relative(rootDirectory, source.fileName).replaceAll(node_path_1.default.sep, "/");
exports.projectPath = projectPath;
const identityKey = ({ file, symbol }) => `${file}#${symbol}`;
exports.identityKey = identityKey;
const present = (item) => item !== undefined;
// Walk the frontier of value bindings together. The session memoizes both hits and misses for
// later selector queries. A receiver can retain import provenance even when a member is unknown.
function primeSymbols(session, nodes) {
    const seen = new Set();
    const pending = [];
    const add = (node) => {
        while (node && !seen.has(node)) {
            seen.add(node);
            pending.push(node);
            node = isPropertyAccessExpression(node) ? node.expression : undefined;
        }
    };
    nodes.forEach(add);
    while (pending.length) {
        const sites = pending.splice(0);
        const raw = session.symbols(sites).filter(present);
        const targets = session.aliases(raw).filter(present);
        const symbols = [...new Set([...raw, ...targets])];
        const declarations = session.symbolDeclarations(symbols).flat().filter(present);
        session.valueDeclarations(symbols);
        const exports = declarations.filter(isExportSpecifier);
        for (const declaration of [...sites, ...declarations]) {
            if (isVariableDeclaration(declaration))
                add(declaration.initializer);
        }
        if (exports.length) {
            const locals = session.exportLocalTargets(exports).filter(present);
            for (const group of session.symbolDeclarations(locals)) {
                for (const local of group)
                    add(local);
            }
        }
    }
}
const resolvedSymbol = (session, symbol) => symbol && session.aliases([symbol])[0];
exports.resolvedSymbol = resolvedSymbol;
const declarations = (session, symbol) => symbol ? session.symbolDeclarations([symbol])[0].filter(present) : [];
// A surviving import still proves where the spelling came from. It cannot establish
// an identity if a sibling declaration of the binding or its target is unavailable.
function completeBinding(session, node) {
    const [raw] = session.symbols([node]);
    const target = (0, exports.resolvedSymbol)(session, raw);
    if (!raw || !target)
        return undefined;
    const symbols = raw === target ? [target] : [target, raw];
    const groups = session.symbolDeclarations(symbols);
    const values = session.valueDeclarations(symbols);
    if (symbols.some((symbol, i) => symbol.valueDeclaration && !values[i]))
        return undefined;
    const [nodes, imports] = groups;
    if (!nodes.every(present) || imports?.includes(undefined))
        return undefined;
    return { target, nodes };
}
const declarationsOf = (session, node) => completeBinding(session, node)?.nodes.slice() ?? [];
exports.declarationsOf = declarationsOf;
function identitiesOf(session, node, rootDirectory) {
    const binding = completeBinding(session, node);
    if (!binding)
        return [];
    return binding.nodes.flatMap((declaration) => {
        const symbol = isVariableDeclaration(declaration) || isFunctionDeclaration(declaration) ||
            isClassDeclaration(declaration) || isInterfaceDeclaration(declaration) ||
            isTypeAliasDeclaration(declaration) || isEnumDeclaration(declaration)
            ? declaration.name?.getText()
            : binding.target.name;
        return symbol === undefined ? [] : [{ file: (0, exports.projectPath)(declaration.getSourceFile(), rootDirectory, session), symbol }];
    });
}
function moduleOf(declaration) {
    for (let node = declaration.parent; node; node = node.parent) {
        if (isImportDeclaration(node) || isExportDeclaration(node)) {
            const specifier = node.moduleSpecifier;
            return specifier && isStringLiteralLikeNode(specifier) ? specifier.text : undefined;
        }
    }
    return undefined;
}
const packageModule = (module, name) => module === name || module?.startsWith(`${name}/`) === true;
const comesFromPackage = (session, node, name) => {
    const raw = session.symbols([node])[0];
    const origins = [...declarations(session, raw), ...declarations(session, (0, exports.resolvedSymbol)(session, raw))];
    return origins.some((declaration) => {
        const source = declaration.getSourceFile();
        const file = session.dependencyPathOf(source) ?? session.pathOf(source);
        return Boolean(file && `/${file}`.includes(`/node_modules/${name}/`)) || packageModule(moduleOf(declaration), name);
    });
};
exports.comesFromPackage = comesFromPackage;
const directImportMatches = (declaration, selector) => {
    if (!packageModule(moduleOf(declaration), selector.packageName))
        return false;
    if (isImportSpecifier(declaration)) {
        return (declaration.propertyName ?? declaration.name).text === selector.exportName;
    }
    return isImportClause(declaration) && !!declaration.name && selector.exportName === "default";
};
function comesFromPackageExport(session, node, selector, seen = new Set()) {
    if (seen.has(node))
        return false;
    seen.add(node);
    const raw = session.symbols([node])[0];
    const imports = declarations(session, raw);
    if (imports.some((declaration) => directImportMatches(declaration, selector)))
        return true;
    const target = (0, exports.resolvedSymbol)(session, raw);
    if (target?.name === selector.exportName && (0, exports.comesFromPackage)(session, node, selector.packageName))
        return true;
    if (isPropertyAccessExpression(node) && node.name.text === selector.exportName &&
        (0, exports.comesFromPackage)(session, node.expression, selector.packageName))
        return true;
    return [node, ...imports, ...declarations(session, target)].some((declaration) => {
        if (isVariableDeclaration(declaration) && declaration.initializer) {
            return comesFromPackageExport(session, declaration.initializer, selector, seen);
        }
        if (!isExportSpecifier(declaration))
            return false;
        const local = session.exportLocalTargets([declaration])[0];
        return declarations(session, local).some((item) => directImportMatches(item, selector) || comesFromPackageExport(session, item, selector, seen));
    });
}
