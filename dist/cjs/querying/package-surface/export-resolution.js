"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.inspectExportSurface = void 0;
/** Purpose: Resolve effective exports across local modules, including star conflicts and cycles. */
const node_path_1 = __importDefault(require("node:path"));
const ts_morph_1 = require("ts-morph");
const relative = (value) => value.replaceAll("\\", "/");
const symbolIdentity = (node, name, rootDirectory) => {
    const source = node.getSourceFile();
    return `${relative(node_path_1.default.relative(rootDirectory, source.getFilePath()))}:${node.getSymbol()?.getName() ?? name}`;
};
const explicitExportNames = (source) => {
    const names = new Set();
    for (const declaration of source.getExportDeclarations()) {
        const namespace = declaration.getNamespaceExport();
        if (namespace !== undefined)
            names.add(namespace.getName());
        for (const specifier of declaration.getNamedExports())
            names.add(specifier.getAliasNode()?.getText() ?? specifier.getName());
    }
    for (const statement of source.compilerNode.statements) {
        const modifiers = ts_morph_1.ts.canHaveModifiers(statement) ? ts_morph_1.ts.getModifiers(statement) ?? [] : [];
        if (!modifiers.some(({ kind }) => kind === ts_morph_1.ts.SyntaxKind.ExportKeyword))
            continue;
        if (modifiers.some(({ kind }) => kind === ts_morph_1.ts.SyntaxKind.DefaultKeyword)) {
            names.add("default");
            continue;
        }
        if (ts_morph_1.ts.isVariableStatement(statement)) {
            for (const declaration of statement.declarationList.declarations) {
                const addBinding = (name) => {
                    if (ts_morph_1.ts.isIdentifier(name))
                        names.add(name.text);
                    else
                        for (const element of name.elements) {
                            if (!ts_morph_1.ts.isOmittedExpression(element))
                                addBinding(element.name);
                        }
                };
                addBinding(declaration.name);
            }
        }
        else if (ts_morph_1.ts.isFunctionDeclaration(statement) || ts_morph_1.ts.isClassDeclaration(statement) || ts_morph_1.ts.isInterfaceDeclaration(statement) ||
            ts_morph_1.ts.isTypeAliasDeclaration(statement) || ts_morph_1.ts.isEnumDeclaration(statement) || ts_morph_1.ts.isModuleDeclaration(statement)) {
            if (statement.name !== undefined && ts_morph_1.ts.isIdentifier(statement.name))
                names.add(statement.name.text);
        }
    }
    return names;
};
const addCandidates = (into, name, nodes, rootDirectory) => {
    const candidates = into.get(name) ?? new Map();
    let changed = !into.has(name);
    for (const node of nodes) {
        const identity = symbolIdentity(node, name, rootDirectory);
        const declarations = candidates.get(identity) ?? [];
        if (!declarations.includes(node)) {
            declarations.push(node);
            candidates.set(identity, declarations);
            changed = true;
        }
    }
    into.set(name, candidates);
    return changed;
};
const checkerExports = (source, rootDirectory) => {
    const exports = new Map();
    for (const [name, nodes] of source.getExportedDeclarations())
        addCandidates(exports, name, nodes, rootDirectory);
    return exports;
};
const hasValueShadow = (candidates) => candidates !== undefined && [...candidates.values()].flat().some((node) => !ts_morph_1.Node.isSourceFile(node));
const inspectExportSurface = (entry, rootDirectory) => {
    const files = new Set();
    const issues = new Set();
    const modules = new Map();
    const visit = (source) => {
        if (modules.has(source))
            return;
        const filePath = relative(node_path_1.default.relative(rootDirectory, source.getFilePath()));
        files.add(filePath);
        if (source.compilerNode.statements.some((statement) => ts_morph_1.ts.isExportAssignment(statement) && statement.isExportEquals))
            issues.add(`${filePath} uses unsupported export =`);
        const module = { explicit: explicitExportNames(source), named: [], namespaces: [], stars: [], unresolvedStars: [], exports: new Map(), ambiguous: new Set() };
        modules.set(source, module);
        for (const declaration of source.getExportDeclarations()) {
            const specifier = declaration.getModuleSpecifierValue();
            if (specifier === undefined)
                continue;
            const target = declaration.getModuleSpecifierSourceFile();
            const named = declaration.getNamedExports();
            if (target === undefined) {
                // Named and namespace forms are reported by the name they expose; a bare star has none.
                if (named.length === 0 && declaration.getNamespaceExport() === undefined)
                    module.unresolvedStars.push(`${filePath} has an unresolved re-export ${specifier}`);
                continue;
            }
            if (named.length > 0) {
                for (const item of named) {
                    const imported = item.getName();
                    const exported = item.getAliasNode()?.getText() ?? imported;
                    const targetDeclarations = target.getExportedDeclarations().get(imported);
                    const targetSymbol = target.getExportSymbols().find((symbol) => symbol.getName() === imported);
                    const missingAlias = targetSymbol !== undefined && (targetSymbol.getFlags() & ts_morph_1.ts.SymbolFlags.Alias) !== 0 &&
                        (targetSymbol.getAliasedSymbol()?.getDeclarations()?.length ?? 0) === 0;
                    const missing = targetDeclarations === undefined || targetDeclarations.length === 0 || missingAlias
                        ? `${filePath} re-exports missing name ${imported} from ${specifier}`
                        : undefined;
                    module.named.push({ exported, imported, missing, target });
                    const declarations = source.getExportedDeclarations().get(exported);
                    if (declarations !== undefined)
                        addCandidates(module.exports, exported, declarations, rootDirectory);
                }
            }
            else if (declaration.getNamespaceExport() === undefined) {
                module.stars.push(target);
            }
            else {
                module.namespaces.push({ name: declaration.getNamespaceExport().getName(), source: target });
            }
            if (!target.isInNodeModules())
                visit(target);
        }
        const checker = checkerExports(source, rootDirectory);
        for (const name of module.explicit)
            if (!module.exports.has(name)) {
                const declarations = checker.get(name);
                if (declarations !== undefined)
                    module.exports.set(name, declarations);
            }
        for (const [name, declarations] of checker)
            for (const nodes of declarations.values())
                for (const node of nodes) {
                    if (!ts_morph_1.Node.isSourceFile(node) || node.isInNodeModules())
                        continue;
                    module.namespaces.push({ name, source: node });
                    visit(node);
                }
    };
    visit(entry);
    // Resolve star graphs to a fixed point: diamonds deduplicate and cycles keep declarations found on another branch.
    let changed = true;
    while (changed) {
        changed = false;
        for (const module of modules.values())
            for (const target of module.stars) {
                const targetExports = modules.get(target)?.exports ?? checkerExports(target, rootDirectory);
                for (const [name, candidates] of targetExports) {
                    if (name === "default" || module.explicit.has(name))
                        continue;
                    changed = addCandidates(module.exports, name, [...candidates.values()].flat(), rootDirectory) || changed;
                }
            }
    }
    // Ambiguity belongs to the module where stars meet, then follows named aliases outward.
    let ambiguityChanged = true;
    while (ambiguityChanged) {
        ambiguityChanged = false;
        for (const module of modules.values()) {
            for (const [name, candidates] of module.exports) {
                if (!module.explicit.has(name) && candidates.size > 1 && !module.ambiguous.has(name)) {
                    module.ambiguous.add(name);
                    ambiguityChanged = true;
                }
            }
            for (const { exported, imported, target } of module.named) {
                const targetModule = modules.get(target);
                if (targetModule?.ambiguous.has(imported) && !module.ambiguous.has(exported)) {
                    module.ambiguous.add(exported);
                    ambiguityChanged = true;
                }
            }
            for (const target of module.stars)
                for (const name of modules.get(target)?.ambiguous ?? []) {
                    if (name !== "default" && !module.explicit.has(name) && !module.ambiguous.has(name)) {
                        module.ambiguous.add(name);
                        ambiguityChanged = true;
                    }
                }
        }
    }
    // A named re-export exposes one name of its target, so only that name's chain can lose anything.
    const followed = new Set();
    const followName = (source, name) => {
        const module = modules.get(source);
        const key = `${source.getFilePath()}\u0000${name}`;
        if (module === undefined || followed.has(key))
            return;
        followed.add(key);
        if (module.explicit.has(name)) {
            followNamed(module, (exported) => exported === name);
        }
        else if (name !== "default") {
            if ((module.exports.get(name)?.size ?? 0) === 0)
                for (const issue of module.unresolvedStars)
                    issues.add(issue);
            for (const star of module.stars)
                followName(star, name);
        }
    };
    const followNamed = (module, exposes) => {
        for (const { exported, imported, missing, target } of module.named) {
            if (!exposes(exported))
                continue;
            if (missing !== undefined)
                issues.add(missing);
            followName(target, imported);
        }
    };
    const visitVisible = (source, owner, prefix, ancestors, hidden) => {
        if (ancestors.has(source))
            return;
        const module = modules.get(source);
        if (module === undefined)
            return;
        const inside = new Set([...ancestors, source]);
        for (const name of module.explicit) {
            if (!hidden.has(name) && (module.exports.get(name)?.size ?? 0) === 0)
                issues.add(`${prefix}${name} resolves to no declaration`);
        }
        for (const issue of module.unresolvedStars)
            issues.add(issue);
        followNamed(module, (name) => !hidden.has(name));
        for (const namespace of module.namespaces) {
            const shadowed = hasValueShadow(owner.exports.get(namespace.name)) || hasValueShadow(module.exports.get(namespace.name));
            const namespaceOwner = modules.get(namespace.source);
            if (!hidden.has(namespace.name) && !shadowed && !owner.ambiguous.has(namespace.name) && namespaceOwner !== undefined)
                visitVisible(namespace.source, namespaceOwner, `${prefix}${namespace.name}.`, inside, new Set());
        }
        const hiddenByModule = new Set([...hidden, ...module.explicit, "default"]);
        for (const star of module.stars)
            visitVisible(star, owner, prefix, inside, hiddenByModule);
    };
    visitVisible(entry, modules.get(entry), "", new Set(), new Set());
    const ambiguous = [];
    const namespaceReachable = new Set();
    const visitNamespaces = (source) => {
        if (namespaceReachable.has(source))
            return;
        namespaceReachable.add(source);
        for (const { source: target } of modules.get(source)?.namespaces ?? [])
            visitNamespaces(target);
    };
    visitNamespaces(entry);
    for (const [source, module] of modules) {
        const filePath = relative(node_path_1.default.relative(rootDirectory, source.getFilePath()));
        for (const name of module.ambiguous) {
            ambiguous.push({ filePath, name });
            if (source === entry || namespaceReachable.has(source))
                issues.add(`${filePath} has ambiguous star export ${name}`);
        }
    }
    return { ambiguous, files: [...files].sort(), issues: [...issues].sort() };
};
exports.inspectExportSurface = inspectExportSurface;
