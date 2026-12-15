import { type SourceFile } from "ts-morph";
import type { DeclRef } from "./typescript-evidence";
export interface AstDeclaration {
    readonly ref: DeclRef;
    readonly owner?: DeclRef;
    readonly callable?: true;
    readonly component?: true;
    readonly typeOnly?: true;
}
export interface DeclarationAssociations {
    readonly declarations: readonly AstDeclaration[];
    declarationAt(node: unknown): DeclRef | undefined;
}
/** Builds exact declaration and name-node associations from already loaded Project sources. */
export declare const collectDeclarationAssociations: (sources: Iterable<SourceFile>, rootDirectory: string) => DeclarationAssociations;
