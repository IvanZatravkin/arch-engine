/** Purpose: Resolve local bindings that preserve configured call-result provenance. */
import * as ast from "typescript7/ast";
import type { QuerySession } from "./ts7-session";
type MemberOrigins = ReadonlyMap<string, ReadonlySet<string>>;
type MutableMemberOrigins = Map<string, Set<string>>;
type ValueBindings = {
    readonly declarations: ReadonlyMap<ast.Identifier, readonly ast.Node[]>;
    readonly objects: Map<ast.Node, MutableMemberOrigins>;
    readonly source: ast.SourceFile;
    readonly values: Map<ast.Node, Set<string>>;
};
type SourceNodes = {
    readonly calls: ast.CallExpression[];
    readonly elements: ast.JsxOpeningLikeElement[];
    readonly identifiers: ast.Identifier[];
    readonly properties: (ast.PropertyAssignment | ast.ShorthandPropertyAssignment)[];
    readonly shorthands: ast.ShorthandPropertyAssignment[];
    readonly variables: ast.VariableDeclaration[];
};
declare const propertyName: (property: ast.PropertyAssignment | ast.ShorthandPropertyAssignment) => string;
declare const collectSourceNodes: (source: ast.SourceFile) => SourceNodes;
declare const createValueBindings: (session: QuerySession, source: ast.SourceFile, identifiers: readonly ast.Identifier[], shorthands: readonly ast.ShorthandPropertyAssignment[]) => ValueBindings;
declare const valueOrigins: (node: ast.Node | undefined, bindings: ValueBindings, calls: ReadonlyMap<number, MemberOrigins>) => Set<string>;
declare const propagateValueBindings: (variables: readonly ast.VariableDeclaration[], bindings: ValueBindings, calls: ReadonlyMap<number, MemberOrigins>) => void;
declare const objectProperties: (node: ast.Node, bindings: ValueBindings, calls: ReadonlyMap<number, MemberOrigins>, seen?: Set<ast.Node>) => readonly {
    readonly name: string;
    readonly origins: ReadonlySet<string>;
}[];
export { collectSourceNodes, createValueBindings, objectProperties, propagateValueBindings, propertyName, valueOrigins, };
export type { MemberOrigins, MutableMemberOrigins, SourceNodes, ValueBindings };
