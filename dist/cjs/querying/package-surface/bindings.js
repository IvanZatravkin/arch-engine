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
exports.packageBindings = packageBindings;
/** Purpose: Materialize only the checker bindings reachable from a package's declared entries. */
const ast = __importStar(require("typescript7/ast"));
const semantics_1 = require("../ts7-evidence/semantics");
const ts7_symbols_1 = require("../ts7-symbols");
// A merged value and type can expose both a local declaration and a forwarding specifier.
// Resolve each forwarding site before combining its declarations with the local ones.
function declarationsOf(session, symbols) {
    const raw = (0, semantics_1.paired)(symbols, session.symbolDeclarations(symbols));
    const sites = [...raw.values()].flat().filter((node) => node !== undefined);
    const specifiers = sites.filter(ast.isExportSpecifier);
    const locals = (0, semantics_1.paired)(specifiers, session.exportLocalTargets(specifiers));
    const names = sites.flatMap((node) => {
        if (ast.isExportAssignment(node) && ast.isIdentifier(node.expression))
            return [node.expression];
        if (ast.isImportSpecifier(node) || ast.isNamespaceImport(node) || ast.isNamespaceExport(node) ||
            ast.isImportClause(node) && node.name)
            return [node.name];
        return [];
    });
    const references = (0, semantics_1.paired)(names, session.symbols(names));
    const aliases = [...locals.values(), ...references.values()].filter((symbol) => symbol !== undefined);
    const resolved = (0, semantics_1.paired)(aliases, session.aliases(aliases));
    const all = [...new Set([...symbols, ...aliases, ...resolved.values()].filter((symbol) => symbol !== undefined))];
    const declarations = (0, semantics_1.paired)(all, session.symbolDeclarations(all));
    const values = (0, semantics_1.paired)(all, session.valueDeclarations(all));
    const complete = (symbol) => (!symbol.valueDeclaration || values.get(symbol) !== undefined) &&
        declarations.get(symbol)?.includes(undefined) === false;
    const expand = (symbol) => {
        if (!complete(symbol))
            return [];
        const nodes = [];
        for (const site of raw.get(symbol) ?? []) {
            if (!site)
                return [];
            let target;
            if (ast.isExportSpecifier(site))
                target = locals.get(site);
            else if (ast.isExportAssignment(site) && ast.isIdentifier(site.expression))
                target = references.get(site.expression);
            else if (ast.isImportSpecifier(site) || ast.isNamespaceImport(site) || ast.isNamespaceExport(site) || ast.isImportClause(site))
                target = site.name && references.get(site.name);
            else {
                nodes.push(ast.isExportAssignment(site) ? site.expression : site);
                continue;
            }
            const binding = target && resolved.get(target);
            if (!target || !complete(target) || !binding || !complete(binding))
                return [];
            const destinations = declarations.get(binding);
            if (!destinations?.length)
                return [];
            for (const node of destinations) {
                if (!node || ast.isExportSpecifier(node) || ast.isImportSpecifier(node))
                    return [];
                nodes.push(ast.isExportAssignment(node) ? node.expression : node);
            }
        }
        return [...new Set(nodes)];
    };
    return (0, semantics_1.paired)(symbols, symbols.map(expand));
}
function packageBindings(session, rootDirectory, entries) {
    const tables = new Map();
    const targets = new Map();
    const file = (source) => (0, ts7_symbols_1.projectPath)(source, rootDirectory, session);
    const external = (source) => session.isDependency(source) || file(source).split("/").includes("node_modules");
    const queue = new Set();
    const add = (source) => {
        if (source && !tables.has(source))
            queue.add(source);
    };
    for (const entry of entries)
        if (entry.state === "resolved" && entry.module)
            add(session.sourceFor(entry.module));
    while (queue.size) {
        const sources = [...queue];
        queue.clear();
        const modules = (0, semantics_1.paired)(sources, session.moduleSymbols(sources));
        const symbols = [...modules.values()].filter((symbol) => symbol !== undefined);
        const exports = (0, semantics_1.paired)(symbols, session.exportsOfModules(symbols));
        const nodes = declarationsOf(session, [...exports.values()].flat());
        for (const source of sources) {
            const symbol = modules.get(source);
            const table = new Map();
            tables.set(source, table);
            for (const item of symbol ? exports.get(symbol) ?? [] : [])
                table.set(item.name, nodes.get(item));
        }
        const installed = [];
        for (const source of sources) {
            if (external(source))
                continue;
            for (const statement of source.statements) {
                if (!ast.isExportDeclaration(statement) || !statement.moduleSpecifier)
                    continue;
                const decision = session.resolutionOf(statement.moduleSpecifier);
                const target = decision.file && session.sourceFor(decision.file);
                if (target) {
                    targets.set(statement, target);
                    add(target);
                }
                else if (decision.state === "external" && decision.file)
                    installed.push(statement);
            }
            for (const group of tables.get(source).values()) {
                for (const node of group)
                    if (ast.isSourceFile(node) && !external(node))
                        add(node);
            }
        }
        const imported = (0, semantics_1.paired)(installed, session.symbols(installed.map((item) => item.moduleSpecifier)));
        const owners = [...imported.values()].filter((symbol) => symbol !== undefined);
        const handles = (0, semantics_1.paired)(owners, session.symbolDeclarations(owners));
        for (const [statement, symbol] of imported) {
            const group = symbol && handles.get(symbol);
            if (group?.length !== 1 || !group[0] || !ast.isSourceFile(group[0]) || !session.isDependency(group[0]))
                continue;
            targets.set(statement, group[0]);
            add(group[0]);
        }
    }
    return { session, file, external, target: (node) => targets.get(node), declarations: (source) => tables.get(source) };
}
