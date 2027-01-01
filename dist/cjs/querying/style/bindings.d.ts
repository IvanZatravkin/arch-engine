/** Purpose: Share ownership checks and batched symbol reads across one style walk. */
import * as ast from "typescript7/ast";
import type { QuerySession } from "../ts7-session";
import { type PackageExportSelector, type SymbolIdentity } from "../ts7-symbols";
export declare const isConst: (node: ast.VariableDeclaration) => boolean;
export declare function styleBindings(session: QuerySession, root: string, checked: boolean): {
    prime: (nodes: readonly ast.Node[]) => void;
    path: (source: ast.SourceFile) => string;
    matches: (node: ast.Node, selector: PackageExportSelector) => boolean;
    declarations(node: ast.Node): ast.Node[];
    identities(node: ast.Node): SymbolIdentity[];
    shorthand(property: ast.ShorthandPropertyAssignment): ast.ExpressionBase | ast.ObjectBindingPattern | ast.ArrayBindingPattern | ast.ComputedPropertyName;
};
export type StyleBindings = ReturnType<typeof styleBindings>;
