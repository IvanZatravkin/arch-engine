/** Purpose: Resolve exact styled-callback inputs flowing into one CSS declaration. */
import { Node as MorphNode, type CallExpression } from "ts-morph";
type StyleInputBindings = ReadonlyMap<string, ReadonlySet<string>>;
declare const rootStyleBindings: (node: MorphNode, inherited: StyleInputBindings, rootDirectory: string) => StyleInputBindings;
declare const calledStyleBindings: (declaration: MorphNode, call: CallExpression, inherited: StyleInputBindings, rootDirectory: string) => StyleInputBindings;
declare const styleInputsOf: (node: MorphNode | undefined, bindings: StyleInputBindings, rootDirectory: string) => string[];
declare const staticPropertyName: (node: MorphNode, rootDirectory: string, seen?: Set<MorphNode<import("ts-morph").ts.Node>>) => string | undefined;
export { calledStyleBindings, rootStyleBindings, staticPropertyName, styleInputsOf, };
export type { StyleInputBindings };
