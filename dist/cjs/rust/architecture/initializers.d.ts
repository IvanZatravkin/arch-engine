/** Purpose: Classify Rust const/static initializer expressions and emit recursive initializer trees. */
import type { RustSyntaxNode } from "../syntax";
import { type Frame, type RustArchitectureDeclaration, type RustArchitectureSite, type RustInitializerKind } from "./support";
export interface ExprClassification {
    readonly initializerKind: RustInitializerKind;
    readonly initializerType?: string;
    readonly valuePath?: string;
    readonly containerNode?: RustSyntaxNode;
}
/** Classifies an initializer expression for `const` and `static` declarations. */
export declare const classifyExpr: (expr: RustSyntaxNode) => ExprClassification;
/** Recursively emits `site:initializer` nodes for struct, array, and tuple initializers. */
export declare const collectInitializerTree: (containerNode: RustSyntaxNode, parentSiteIdentity: string | undefined, decl: RustArchitectureDeclaration, frame: Frame, filePath: string, sites: RustArchitectureSite[]) => void;
