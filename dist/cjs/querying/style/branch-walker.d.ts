/** Purpose: Traverse function, conditional, and transparent style expression branches. */
import * as ast from "typescript7/ast";
import type { StylePath, VisitStyle } from "./value-walker";
export declare function visitStyleBranch(node: ast.Node, path: StylePath, visit: VisitStyle): boolean;
