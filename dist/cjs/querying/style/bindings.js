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
exports.isConst = void 0;
exports.styleBindings = styleBindings;
/** Purpose: Share ownership checks and batched symbol reads across one style walk. */
const ast = __importStar(require("typescript7/ast"));
const ts7_symbols_1 = require("../ts7-symbols");
const isConst = (node) => ast.isVariableDeclarationList(node.parent) && ast.isVariableStatement(node.parent.parent) &&
    (node.parent.flags & ast.NodeFlags.BlockScoped) === ast.NodeFlags.Const;
exports.isConst = isConst;
function styleBindings(session, root, checked) {
    const declarations = new Map();
    const identities = new Map();
    const visited = new Set();
    function prime(nodes) {
        if (!checked)
            return;
        const sites = [];
        const shorthands = [];
        const visit = (node) => {
            if (visited.has(node))
                return;
            visited.add(node);
            if (ast.isShorthandPropertyAssignment(node))
                shorthands.push(node);
            if (ast.isIdentifier(node) || ast.isPropertyAccessExpression(node) || ast.isElementAccessExpression(node))
                sites.push(node);
            node.forEachChild(visit);
        };
        nodes.forEach(visit);
        (0, ts7_symbols_1.primeSymbols)(session, sites);
        if (shorthands.length) {
            const raw = session.shorthands(shorthands).filter((symbol) => symbol !== undefined);
            const resolved = session.aliases(raw).filter((symbol) => symbol !== undefined);
            session.symbolDeclarations(resolved);
            session.valueDeclarations(resolved);
        }
    }
    return {
        prime,
        path: (source) => (0, ts7_symbols_1.projectPath)(source, root, session),
        matches: (node, selector) => checked && (0, ts7_symbols_1.comesFromPackageExport)(session, node, selector),
        declarations(node) {
            if (!checked)
                return [];
            const cached = declarations.get(node);
            if (cached)
                return cached;
            const result = (0, ts7_symbols_1.declarationsOf)(session, node);
            declarations.set(node, result);
            return result;
        },
        identities(node) {
            if (!checked)
                return [];
            const cached = identities.get(node);
            if (cached)
                return cached;
            const result = (0, ts7_symbols_1.identitiesOf)(session, node, root);
            identities.set(node, result);
            return result;
        },
        shorthand(property) {
            if (!checked)
                return property.name;
            const symbol = (0, ts7_symbols_1.resolvedSymbol)(session, session.shorthands([property])[0]);
            if (!symbol || session.symbolDeclarations([symbol])[0].includes(undefined))
                return property.name;
            const declaration = session.valueDeclarations([symbol])[0];
            if (declaration && ast.isVariableDeclaration(declaration))
                return (0, exports.isConst)(declaration) ? declaration.initializer ?? property.name : declaration.name;
            if (declaration && (ast.isParameterDeclaration(declaration) || ast.isBindingElement(declaration)))
                return declaration.name ?? property.name;
            return property.name;
        },
    };
}
