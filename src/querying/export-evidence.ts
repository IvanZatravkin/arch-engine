/** Purpose: Collect checker-backed export targets without losing the exporting module's alias. */
import type { SourceFile } from "ts-morph";

import { locationOf } from "./source-module-ast";

import type { DeclarationRef, ExportFact, SourceModuleFact } from "./index";
import type { DeclarationEvidence, DeclRef } from "./typescript-evidence";

export interface ModuleExportEvidence {
  readonly name: string;
  readonly target?: DeclRef;
  readonly typeOnly: boolean;
  readonly signature: string | null;
  readonly signatureEvidence?: DeclarationEvidence["signatureEvidence"][number];
}

export type ExportObservation = ModuleExportEvidence;
export type ExportSignature = Pick<ModuleExportEvidence, "signature" | "signatureEvidence">;

const typeOnlyExportNames = (sourceFile: SourceFile): ReadonlySet<string> => {
  const typeOnlyNames = new Set<string>();
  const runtimeNames = new Set<string>();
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
        if (name !== "default") bucket.add(name);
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

const isTypeOnlyExport = (typeOnlyNames: ReadonlySet<string>, name: string, kind: string | undefined): boolean =>
  typeOnlyNames.has(name) || kind === "interface" || kind === "type";

/** `getExportedDeclarations` preserves each barrel's name while resolving aliases to their declarations. */
export const collectModuleExportEvidence = (
  sourceFile: SourceFile,
  declarationAt: (node: unknown) => DeclRef | undefined,
  signatureFor: (declaration: unknown) => ExportSignature,
): readonly ModuleExportEvidence[] => {
  const typeOnlyNames = typeOnlyExportNames(sourceFile);
  return [...sourceFile.getExportedDeclarations()].flatMap(([name, declarations]) =>
    declarations.map((declaration) => {
      const target = declarationAt(declaration);
      return {
        name,
        ...(target === undefined ? {} : { target }),
        typeOnly: isTypeOnlyExport(typeOnlyNames, name, target?.kind),
        ...signatureFor(declaration),
      };
    }),
  );
};

export const collectExportEvidence = collectModuleExportEvidence;

const uniqueExports = (exports: readonly ExportFact[]): ExportFact[] => {
  const seen = new Set<string>();
  return exports.filter((exportFact) => {
    const target = exportFact.target === undefined
      ? ""
      : `${exportFact.target.filePath}:${exportFact.target.name}`;
    const key = `${exportFact.sourceFile}:${exportFact.exportedName}:${target}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

export const collectExports = (
  modules: readonly SourceModuleFact[],
  sourceFiles: ReadonlyMap<string, SourceFile>,
  refForNode: (node: unknown) => DeclarationRef | undefined,
): readonly ExportFact[] => {
  const exports: ExportFact[] = [];
  for (const module of modules) {
    const sourceFile = sourceFiles.get(module.absolutePath);
    if (sourceFile === undefined) throw new Error(`Checked source is not loaded: ${module.filePath}`);
    const typeOnlyNames = typeOnlyExportNames(sourceFile);
    for (const [exportedName, declarations] of sourceFile.getExportedDeclarations()) {
      for (const declaration of declarations) {
        const target = refForNode(declaration);
        const location = locationOf(declaration);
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
