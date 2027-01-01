/** Purpose: Resolve exact styled-callback inputs flowing into one CSS declaration. */
import * as ast from "typescript7/ast";
import type { CallExpression } from "typescript7/ast";
import type { StyleBindings } from "./bindings";
type StyleInputBindings = ReadonlyMap<ast.Node, ReadonlySet<string>>;
declare const rootStyleBindings: (node: ast.Node, inherited: StyleInputBindings, lookup: StyleBindings) => StyleInputBindings;
declare const calledStyleBindings: (declaration: ast.Node, call: CallExpression, inherited: StyleInputBindings, lookup: StyleBindings) => StyleInputBindings;
declare const styleInputsOf: (node: ast.Node | undefined, bindings: StyleInputBindings, lookup: StyleBindings) => string[];
declare const staticPropertyName: (node: ast.Node, lookup: StyleBindings, seen?: Set<ast.Node>) => string | undefined;
export { calledStyleBindings, rootStyleBindings, staticPropertyName, styleInputsOf, };
export type { StyleInputBindings };
