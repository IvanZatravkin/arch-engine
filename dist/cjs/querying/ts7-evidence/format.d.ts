/** Purpose: Isolate recoverable native printer failures to the affected signatures. */
import type { Node } from "typescript7/ast";
import { type QuerySession } from "../ts7-session";
export declare function formatSignatureText(session: QuerySession, nodes: readonly Node[]): (string | undefined)[];
export type Formatting = {
    text: string;
} | {
    detail: string;
};
export declare function formatBatch(nodes: readonly Node[], format: (nodes: readonly Node[]) => readonly (string | undefined)[], failure: string): Map<Node, Formatting>;
