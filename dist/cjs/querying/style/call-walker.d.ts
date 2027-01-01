/** Purpose: Resolve style helper calls and finite recipe-map branches. */
import * as ast from "typescript7/ast";
import type { StylePath, VisitStyle } from "./value-walker";
export declare function visitStyleCall(node: ast.CallExpression, path: StylePath, visit: VisitStyle): void;
