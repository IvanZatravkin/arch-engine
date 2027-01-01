/** Purpose: Select review and legacy occurrences from the same ordered syntax index. */
import * as astNs from "typescript7/ast";
import type { Node } from "typescript7/ast";
import type { SymbolObservation } from "../typescript-evidence";
export interface Site {
    readonly node: Node;
    readonly operand: Node;
    readonly kind: SymbolObservation["kind"];
    readonly review: boolean;
    readonly legacy: boolean;
    readonly property?: {
        readonly source: Node;
        readonly key: string;
    };
}
export declare function operandOf(input: Node): Node;
export declare function accessRoot(input: Node): Node;
export declare function literalKey(node: Node): astNs.StringLiteralLikeNode | astNs.NumericLiteral | undefined;
export declare function planSites(nodes: readonly Node[]): Site[];
