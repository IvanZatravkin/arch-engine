/** Purpose: Collect syntactic Rust written type-path sites from host AST positions. */
import type { RustSyntaxNode } from "../syntax";
import { type Frame, type RustArchitectureSite } from "./support";
/** Determines whether descending into `child` enters a type subtree (or exits back into an expression). */
export declare const childInTypeSubtree: (parent: RustSyntaxNode, child: RustSyntaxNode, inTypeSubtree: boolean) => boolean;
/** Collects generic type-parameter names declared on an item or `for_lifetimes` clause. */
export declare const collectTypeParams: (node: RustSyntaxNode) => ReadonlySet<string>;
/** Collects `site:type-reference` facts from a host AST node (not called when already inside a type subtree). */
export declare const collectHostTypePaths: (node: RustSyntaxNode, frame: Frame, filePath: string, sites: RustArchitectureSite[]) => void;
