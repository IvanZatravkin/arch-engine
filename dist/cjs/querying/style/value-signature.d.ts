/** Purpose: Describe style-value AST structure for resolved capability comparison. */
import * as ast from "typescript7/ast";
import { type StyleBindings } from "./bindings";
declare const styleValueSignature: (node: ast.Node | undefined, lookup: StyleBindings) => string;
export { styleValueSignature };
