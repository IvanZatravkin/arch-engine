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
exports.inspectExportSurface = void 0;
/** Purpose: Resolve effective exports across local modules, including star conflicts and cycles. */
const ts = __importStar(require("typescript7/ast"));
const declarations_1 = require("../ts7-evidence/declarations");
const explicitExportNames = (source) => {
    const names = new Set();
    for (const statement of source.statements) {
        if (ts.isExportAssignment(statement) && !statement.isExportEquals)
            names.add("default");
        if (ts.isExportDeclaration(statement)) {
            const clause = statement.exportClause;
            if (clause && ts.isNamespaceExport(clause))
                names.add(clause.name.text);
            else if (clause)
                for (const item of clause.elements)
                    names.add(item.name.text);
        }
        const modifiers = statement.getModifiers() ?? [];
        if (!modifiers.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword))
            continue;
        if (modifiers.some(({ kind }) => kind === ts.SyntaxKind.DefaultKeyword)) {
            names.add("default");
            continue;
        }
        if (ts.isVariableStatement(statement)) {
            for (const declaration of statement.declarationList.declarations) {
                const addBinding = (name) => {
                    if (ts.isIdentifier(name))
                        names.add(name.text);
                    else
                        for (const element of name.elements) {
                            if (element.name)
                                addBinding(element.name);
                        }
                };
                addBinding(declaration.name);
            }
        }
        else if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isInterfaceDeclaration(statement) ||
            ts.isTypeAliasDeclaration(statement) || ts.isEnumDeclaration(statement) || ts.isModuleDeclaration(statement)) {
            if (statement.name !== undefined && ts.isIdentifier(statement.name))
                names.add(statement.name.text);
        }
    }
    return names;
};
const addCandidates = (into, name, nodes, bindings) => {
    const candidates = into.get(name) ?? new Map();
    let changed = !into.has(name);
    for (const node of nodes) {
        const identity = `${bindings.file(node.getSourceFile())}:${(0, declarations_1.nameOf)(node) ?? name}`;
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
const checkerExports = (source, bindings) => {
    const exports = new Map();
    for (const [name, nodes] of bindings.declarations(source))
        addCandidates(exports, name, nodes, bindings);
    return exports;
};
const hasValueShadow = (candidates) => candidates !== undefined && [...candidates.values()].flat().some((node) => !ts.isSourceFile(node));
const inspectExportSurface = (entry, bindings) => {
    const files = new Set();
    const issues = new Set();
    const modules = new Map();
    const visit = (source) => {
        if (modules.has(source))
            return;
        const filePath = bindings.file(source);
        files.add(filePath);
        if (source.statements.some((statement) => ts.isExportAssignment(statement) && statement.isExportEquals))
            issues.add(`${filePath} uses unsupported export =`);
        const module = { explicit: explicitExportNames(source), named: [], namespaces: [], stars: [], unresolvedStars: [], exports: new Map(), ambiguous: new Set() };
        modules.set(source, module);
        for (const declaration of source.statements) {
            if (!ts.isExportDeclaration(declaration) || !declaration.moduleSpecifier ||
                !ts.isStringLiteralLikeNode(declaration.moduleSpecifier))
                continue;
            const specifier = declaration.moduleSpecifier.text;
            const target = bindings.target(declaration);
            const clause = declaration.exportClause;
            if (target === undefined) {
                // Named and namespace forms are reported by the name they expose; a bare star has none.
                if (!clause)
                    module.unresolvedStars.push(`${filePath} has an unresolved re-export ${specifier}`);
                continue;
            }
            if (clause && ts.isNamedExports(clause)) {
                for (const item of clause.elements) {
                    const imported = (item.propertyName ?? item.name).text;
                    const exported = item.name.text;
                    const missing = !bindings.declarations(target).get(imported)?.length
                        ? `${filePath} re-exports missing name ${imported} from ${specifier}`
                        : undefined;
                    module.named.push({ exported, imported, missing, target });
                    const declarations = bindings.declarations(source).get(exported);
                    if (declarations !== undefined)
                        addCandidates(module.exports, exported, declarations, bindings);
                }
            }
            else if (!clause) {
                module.stars.push(target);
            }
            else {
                module.namespaces.push({ name: clause.name.text, source: target });
            }
            if (!bindings.external(target))
                visit(target);
        }
        const checker = checkerExports(source, bindings);
        for (const name of module.explicit)
            if (!module.exports.has(name)) {
                const declarations = checker.get(name);
                if (declarations !== undefined)
                    module.exports.set(name, declarations);
            }
        for (const [name, declarations] of checker)
            for (const nodes of declarations.values())
                for (const node of nodes) {
                    if (!ts.isSourceFile(node) || bindings.external(node))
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
                const targetExports = modules.get(target)?.exports ?? checkerExports(target, bindings);
                for (const [name, candidates] of targetExports) {
                    if (name === "default" || module.explicit.has(name))
                        continue;
                    changed = addCandidates(module.exports, name, [...candidates.values()].flat(), bindings) || changed;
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
        const key = `${source.fileName}\u0000${name}`;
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
        const filePath = bindings.file(source);
        for (const name of module.ambiguous) {
            ambiguous.push({ filePath, name });
            if (source === entry || namespaceReachable.has(source))
                issues.add(`${filePath} has ambiguous star export ${name}`);
        }
    }
    return { ambiguous, files: [...files].sort(), issues: [...issues].sort() };
};
exports.inspectExportSurface = inspectExportSurface;
