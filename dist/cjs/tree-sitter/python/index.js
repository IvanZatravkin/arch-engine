"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.pythonScopeResolver = void 0;
/** Purpose: Resolve Python imports and calls from extracted scopes and captured module facts. */
const calls_1 = require("./calls");
const extract_imports_1 = require("./extract-imports");
const extract_scopes_1 = require("./extract-scopes");
const imports_1 = require("./imports");
const byFile = (values, fileOf) => {
    const result = new Map();
    for (const value of values) {
        const file = fileOf(value);
        const group = result.get(file) ?? [];
        group.push(value);
        result.set(file, group);
    }
    return result;
};
const resolve = (input) => {
    const extractedByFile = new Map();
    for (const facts of input.fileFacts) {
        if (facts.resolverData !== undefined)
            extractedByFile.set(facts.file, facts.resolverData);
    }
    const entitiesByFile = byFile(input.entities, ({ location }) => location.file);
    const declarationsByFile = new Map([...entitiesByFile].map(([file, entities]) => [
        file, entities.filter(({ kind }) => kind === "declaration"),
    ]));
    const siteEntitiesByFile = new Map([...entitiesByFile].map(([file, entities]) => [
        file, entities.filter(({ kind }) => kind === "site"),
    ]));
    const imports = (0, imports_1.resolvePythonImports)({
        declarationsByFile, extractedByFile, files: input.files, modulesByFile: input.modulesByFile, provider: input.provider,
    });
    return {
        collected: ["imports", "relation:calls"],
        relations: [
            ...imports.relations,
            ...(0, calls_1.resolvePythonCalls)({
                entitiesByFile, extractedByFile, provider: input.provider,
                resolvedImports: imports.resolvedImports, siteEntitiesByFile,
            }),
        ],
    };
};
exports.pythonScopeResolver = {
    version: "python-scope-v1",
    collectedFamilies: ["imports", "relation:calls"],
    extract(rootNode, file) {
        const scopesAndCalls = (0, extract_scopes_1.extractPythonScopesAndCalls)(rootNode, file);
        return {
            calls: scopesAndCalls.calls,
            file,
            imports: (0, extract_imports_1.extractPythonImports)(rootNode, file, scopesAndCalls.scopeIdOf),
            scopes: scopesAndCalls.scopes,
        };
    },
    resolve,
};
