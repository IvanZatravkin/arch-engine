/** Purpose: Collect Rust item declarations, struct/union/enum members, and recursive const/static initializers. */
import { type RustSyntaxNode } from "../syntax";
import { type DocInfo } from "./attributes";
import { type Frame, type RustArchitectureDeclaration, type RustArchitectureLimit, type RustArchitectureMember, type RustArchitectureOptions, type RustArchitectureSite } from "./support";
/** Collects non-fn/trait/mod item declarations plus struct/union/enum members and const/static initializers. */
export declare const collectItemDeclaration: (node: RustSyntaxNode, frame: Frame, doc: DocInfo, inCfgTest: boolean, filePath: string, anchor: RustSyntaxNode | undefined, options: RustArchitectureOptions | undefined, declarations: RustArchitectureDeclaration[], members: RustArchitectureMember[], sites: RustArchitectureSite[], limits: RustArchitectureLimit[]) => RustArchitectureDeclaration | undefined;
