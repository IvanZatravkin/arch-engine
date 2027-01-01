/** Purpose: Materialize only the checker bindings reachable from a package's declared entries. */
import * as ast from "typescript7/ast";
import type { Node, SourceFile } from "typescript7/ast";
import type { QuerySession } from "../ts7-session";
import type { PackageEntryFact } from "./types";
export interface PackageBindings {
    readonly session: QuerySession;
    readonly file: (source: SourceFile) => string;
    readonly external: (source: SourceFile) => boolean;
    readonly target: (declaration: ast.ExportDeclaration) => SourceFile | undefined;
    readonly declarations: (source: SourceFile) => ReadonlyMap<string, Node[]>;
}
export declare function packageBindings(session: QuerySession, rootDirectory: string, entries: readonly PackageEntryFact[]): PackageBindings;
