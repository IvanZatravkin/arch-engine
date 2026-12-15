/** Purpose: Parse Rust attributes and doc markers without interpreting macro token trees. */
import { attrPath, isPositiveCfgTest, type RustSyntaxNode } from "../syntax";
import { type RustArchitectureLimit, type RustArchitectureSite } from "./support";
export { attrPath, isPositiveCfgTest };
export interface DocInfo {
    readonly hasDoc: boolean;
    readonly docHidden?: true;
}
export declare const attrContent: (node: RustSyntaxNode) => string;
export declare const attrStringValue: (node: RustSyntaxNode) => string | undefined;
export declare const rustString: (input: string) => string | undefined;
export declare const isOuterDocNode: (node: RustSyntaxNode) => boolean;
export declare const isInnerDocNode: (node: RustSyntaxNode) => boolean;
export declare const collectDocInfo: (nodes: readonly RustSyntaxNode[], mode: "outer" | "inner") => DocInfo;
export declare const mergeDocInfo: (first: DocInfo, second: DocInfo) => DocInfo;
export declare const parseAttributes: (attributes: readonly RustSyntaxNode[], filePath: string, owner: string | undefined, ownerIdentity: string | undefined, inCfgTest: boolean, sites: RustArchitectureSite[], limits: RustArchitectureLimit[]) => void;
