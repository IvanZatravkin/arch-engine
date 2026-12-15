/** Purpose: Resolve selector names and literal fragments for CSS property facts. */
import { Node as MorphNode } from "ts-morph";
export type StyleScalar = string | number | boolean | null;
export interface StylePropertyOrigin {
    readonly column: number;
    readonly endColumn: number;
    readonly endLine: number;
    readonly filePath: string;
    readonly line: number;
}
export declare const originOf: (node: MorphNode, rootDirectory: string) => StylePropertyOrigin;
export declare const scopeOf: (node: MorphNode, rootDirectory: string) => string;
export declare const literalValueOf: (node: MorphNode | undefined, seen?: Set<MorphNode<import("ts-morph").ts.Node>>) => StyleScalar | undefined;
type StyleSelectorPredicate = (name: string) => boolean;
export declare const selectorName: (name: string, isSelector: StyleSelectorPredicate | undefined) => boolean;
export declare const literalsOf: (node: MorphNode | undefined) => string[];
export type { StyleSelectorPredicate };
