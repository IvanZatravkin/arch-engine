/** Purpose: Collect generic declaration and pass-through facts from one source AST. */
import { type Node as MorphNodeType, type SourceFile } from "ts-morph";
import type { QueryContext, SourceDeclarationFact, SourceDeclarationKind, SourceModuleAst, SymbolDeclarationRef } from "./index";
export declare const declarationKind: (node: MorphNodeType) => SourceDeclarationKind | undefined;
export declare const memberName: (node: MorphNodeType) => string | undefined;
export declare const declarationName: (node: MorphNodeType) => string | undefined;
/** The end of a node as a 1-based line and the 1-based column after its last character. */
export declare const endOf: (node: MorphNodeType) => Pick<SourceDeclarationFact, "endLine" | "endColumn">;
export declare function locationOf(node: MorphNodeType, ends?: false): Pick<SourceDeclarationFact, "line" | "column">;
export declare function locationOf(node: MorphNodeType, ends: boolean): Pick<SourceDeclarationFact, "line" | "column" | "endLine" | "endColumn">;
export declare const qualifiedNameOf: (node: MorphNodeType, name?: string) => string | undefined;
/** Finds the nearest declaration that lexically owns this declaration node. */
export declare const declarationOwnerOf: (node: MorphNodeType) => MorphNodeType | undefined;
export declare const sourceModuleAst: (sourceFile: SourceFile, filePath: string, { includeDeclarationSignatures, includeEndPositions, includeNestedDeclarations }: Pick<QueryContext, "includeDeclarationSignatures" | "includeEndPositions" | "includeNestedDeclarations">, relationOwners?: Map<MorphNodeType, SymbolDeclarationRef>) => SourceModuleAst;
