/** Purpose: Resolve Python imports and calls from extracted scopes and captured module facts. */
import { resolvePythonCalls } from "./calls";
import { extractPythonImports } from "./extract-imports";
import { extractPythonScopesAndCalls } from "./extract-scopes";
import { resolvePythonImports } from "./imports";
import type { PyExtractedFile } from "./types";
import type { TreeSitterScopeResolver, TreeSitterScopeResolverInput } from "../types";

const byFile = <T>(values: readonly T[], fileOf: (value: T) => string): Map<string, T[]> => {
  const result = new Map<string, T[]>();
  for (const value of values) {
    const file = fileOf(value);
    const group = result.get(file) ?? [];
    group.push(value);
    result.set(file, group);
  }
  return result;
};

const resolve = (input: TreeSitterScopeResolverInput) => {
  const extractedByFile = new Map<string, PyExtractedFile>();
  for (const facts of input.fileFacts) {
    if (facts.resolverData !== undefined) extractedByFile.set(facts.file, facts.resolverData as PyExtractedFile);
  }
  const entitiesByFile = byFile(input.entities, ({ location }) => location.file);
  const declarationsByFile = new Map([...entitiesByFile].map(([file, entities]) => [
    file, entities.filter(({ kind }) => kind === "declaration"),
  ]));
  const siteEntitiesByFile = new Map([...entitiesByFile].map(([file, entities]) => [
    file, entities.filter(({ kind }) => kind === "site"),
  ]));
  const imports = resolvePythonImports({
    declarationsByFile, extractedByFile, files: input.files, modulesByFile: input.modulesByFile, provider: input.provider,
  });
  return {
    collected: ["imports", "relation:calls"],
    relations: [
      ...imports.relations,
      ...resolvePythonCalls({
        entitiesByFile, extractedByFile, provider: input.provider,
        resolvedImports: imports.resolvedImports, siteEntitiesByFile,
      }),
    ],
  };
};

export const pythonScopeResolver: TreeSitterScopeResolver = {
  version: "python-scope-v1",
  collectedFamilies: ["imports", "relation:calls"],
  extract(rootNode, file) {
    const scopesAndCalls = extractPythonScopesAndCalls(rootNode, file);
    return {
      calls: scopesAndCalls.calls,
      file,
      imports: extractPythonImports(rootNode, file, scopesAndCalls.scopeIdOf),
      scopes: scopesAndCalls.scopes,
    } satisfies PyExtractedFile;
  },
  resolve,
};
