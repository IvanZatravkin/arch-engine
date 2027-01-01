import type { Node } from "typescript7/ast";
import type { QuerySession } from "../ts7-session";
import type { DeclarationEvidence } from "../typescript-evidence";
export interface Rendered {
    readonly signature: string;
    readonly evidence: DeclarationEvidence["signatureEvidence"][number] & {
        readonly declaredSource?: string;
    };
}
export declare function unavailable(node: Node, session: QuerySession, detail: string): Rendered;
export declare function declaredSignature(node: Node, session: QuerySession, rendered: ReadonlyMap<Node, Rendered>): Rendered;
