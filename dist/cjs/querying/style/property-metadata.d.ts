/** Purpose: Resolve selector names and literal fragments for CSS property facts. */
import * as ast from "typescript7/ast";
import { type StyleBindings } from "./bindings";
export type StyleScalar = string | number | boolean | null;
export interface StylePropertyOrigin {
    readonly column: number;
    readonly endColumn: number;
    readonly endLine: number;
    readonly filePath: string;
    readonly line: number;
}
export declare const originOf: (node: ast.Node, lookup: StyleBindings) => StylePropertyOrigin;
export declare const scopeOf: (node: ast.Node, lookup: StyleBindings) => string;
export declare const literalValueOf: (node: ast.Node | undefined, lookup: StyleBindings, seen?: Set<ast.Node>) => StyleScalar | undefined;
type StyleSelectorPredicate = (name: string) => boolean;
export declare const selectorName: (name: string, isSelector: StyleSelectorPredicate | undefined) => boolean;
export declare const literalsOf: (node: ast.Node | undefined) => string[];
export type { StyleSelectorPredicate };
