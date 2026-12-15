/** Purpose: Collect syntactic Rust call and expression-macro sites from CST nodes. */
import type { RustSyntaxNode } from "../syntax";
import { type Frame, type RustArchitectureSite } from "./support";
export declare const sameNode: (left: RustSyntaxNode, right: RustSyntaxNode) => boolean;
/** Emits a syntactic call or expression-macro site when `node` represents an invocation. */
export declare const collectCallSite: (node: RustSyntaxNode, parent: RustSyntaxNode | undefined, grandparent: RustSyntaxNode | undefined, siteAnchor: RustSyntaxNode | undefined, outer: readonly RustSyntaxNode[], current: Frame, currentOwner: string | undefined, currentOwnerIdentity: string | undefined, filePath: string, source: string, sourceOffset: (pos: {
    readonly row: number;
    readonly column: number;
}) => number, sites: RustArchitectureSite[]) => void;
