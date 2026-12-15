/** Purpose: Collect checker-backed export targets without losing the exporting module's alias. */
import type { SourceFile } from "ts-morph";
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
/** `getExportedDeclarations` preserves each barrel's name while resolving aliases to their declarations. */
export declare const collectModuleExportEvidence: (sourceFile: SourceFile, declarationAt: (node: unknown) => DeclRef | undefined, signatureFor: (declaration: unknown) => ExportSignature) => readonly ModuleExportEvidence[];
export declare const collectExportEvidence: (sourceFile: SourceFile, declarationAt: (node: unknown) => DeclRef | undefined, signatureFor: (declaration: unknown) => ExportSignature) => readonly ModuleExportEvidence[];
export declare const collectExports: (modules: readonly SourceModuleFact[], sourceFiles: ReadonlyMap<string, SourceFile>, refForNode: (node: unknown) => DeclarationRef | undefined) => readonly ExportFact[];
