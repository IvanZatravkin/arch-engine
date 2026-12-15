"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.collectExports = exports.collectExportEvidence = exports.collectModuleExportEvidence = void 0;
const source_module_ast_1 = require("./source-module-ast");
const typeOnlyExportNames = (sourceFile) => {
    const typeOnlyNames = new Set();
    const runtimeNames = new Set();
    for (const declaration of sourceFile.getExportDeclarations()) {
        const namespace = declaration.getNamespaceExport();
        if (namespace !== undefined) {
            (declaration.isTypeOnly() ? typeOnlyNames : runtimeNames).add(namespace.getName());
            continue;
        }
        const named = declaration.getNamedExports();
        if (named.length === 0) {
            const bucket = declaration.isTypeOnly() ? typeOnlyNames : runtimeNames;
            for (const name of declaration.getModuleSpecifierSourceFile()?.getExportedDeclarations().keys() ?? []) {
                if (name !== "default")
                    bucket.add(name);
            }
            continue;
        }
        for (const item of named) {
            const name = item.getAliasNode()?.getText() ?? item.getName();
            (declaration.isTypeOnly() || item.isTypeOnly() ? typeOnlyNames : runtimeNames).add(name);
        }
    }
    return new Set([...typeOnlyNames].filter((name) => !runtimeNames.has(name)));
};
const isTypeOnlyExport = (typeOnlyNames, name, kind) => typeOnlyNames.has(name) || kind === "interface" || kind === "type";
/** `getExportedDeclarations` preserves each barrel's name while resolving aliases to their declarations. */
const collectModuleExportEvidence = (sourceFile, declarationAt, signatureFor) => {
    const typeOnlyNames = typeOnlyExportNames(sourceFile);
    return [...sourceFile.getExportedDeclarations()].flatMap(([name, declarations]) => declarations.map((declaration) => {
        const target = declarationAt(declaration);
        return {
            name,
            ...(target === undefined ? {} : { target }),
            typeOnly: isTypeOnlyExport(typeOnlyNames, name, target?.kind),
            ...signatureFor(declaration),
        };
    }));
};
exports.collectModuleExportEvidence = collectModuleExportEvidence;
exports.collectExportEvidence = exports.collectModuleExportEvidence;
const uniqueExports = (exports) => {
    const seen = new Set();
    return exports.filter((exportFact) => {
        const target = exportFact.target === undefined
            ? ""
            : `${exportFact.target.filePath}:${exportFact.target.name}`;
        const key = `${exportFact.sourceFile}:${exportFact.exportedName}:${target}`;
        if (seen.has(key))
            return false;
        seen.add(key);
        return true;
    });
};
const collectExports = (modules, sourceFiles, refForNode) => {
    const exports = [];
    for (const module of modules) {
        const sourceFile = sourceFiles.get(module.absolutePath);
        if (sourceFile === undefined)
            throw new Error(`Checked source is not loaded: ${module.filePath}`);
        const typeOnlyNames = typeOnlyExportNames(sourceFile);
        for (const [exportedName, declarations] of sourceFile.getExportedDeclarations()) {
            for (const declaration of declarations) {
                const target = refForNode(declaration);
                const location = (0, source_module_ast_1.locationOf)(declaration);
                exports.push({
                    column: location.column,
                    exportedName,
                    kind: target?.filePath === module.filePath ? "local" : "re-export",
                    line: location.line,
                    sourceFile: module.filePath,
                    target,
                    typeOnly: isTypeOnlyExport(typeOnlyNames, exportedName, target?.kind),
                });
            }
        }
    }
    return uniqueExports(exports);
};
exports.collectExports = collectExports;
