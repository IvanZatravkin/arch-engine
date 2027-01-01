/** Purpose: Select JSX elements by configured syntax and resolved package origins. */
import * as ast from "typescript7/ast";
import { type FactQuery } from "./index";
import { type PackageExportSelector, type SymbolIdentity } from "./ts7-symbols";
interface JsxQueryConfig {
    readonly attributes?: readonly string[];
    readonly id: string;
    readonly intrinsics?: readonly string[];
    readonly origins?: readonly PackageExportSelector[];
}
interface JsxAttributeFact {
    readonly name: string;
    readonly value: string;
}
interface JsxElementFact {
    readonly attributes: readonly JsxAttributeFact[];
    readonly filePath: string;
    readonly intrinsic: string | undefined;
    readonly line: number;
    readonly origins: readonly PackageExportSelector[];
    readonly tag: string;
    readonly target: readonly SymbolIdentity[];
}
declare const jsxIntrinsicName: (tag: ast.Node) => string | undefined;
declare const createJsxQuery: (config: JsxQueryConfig) => FactQuery<JsxElementFact>;
export { createJsxQuery, jsxIntrinsicName };
export type { JsxAttributeFact, JsxElementFact, JsxQueryConfig };
