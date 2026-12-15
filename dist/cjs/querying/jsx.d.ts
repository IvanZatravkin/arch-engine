/** Purpose: Select JSX elements by configured syntax and resolved package origins. */
import { Node as MorphNode } from "ts-morph";
import { type PackageExportSelector, type SymbolIdentity } from "./symbols";
import { type FactQuery } from "./index";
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
declare const jsxIntrinsicName: (tag: MorphNode) => string | undefined;
declare const createJsxQuery: (config: JsxQueryConfig) => FactQuery<JsxElementFact>;
export { createJsxQuery, jsxIntrinsicName };
export type { JsxAttributeFact, JsxElementFact, JsxQueryConfig };
