import type { Node } from "typescript7/ast";
import type { QuerySession } from "../ts7-session";
import { type Rendered } from "./declared";
interface SignatureFormatters {
    readonly print?: QuerySession["formatSignatures"];
    readonly format?: QuerySession["formatSignatures"];
}
export declare function renderSignatures(session: QuerySession, targets: readonly Node[], formatters?: SignatureFormatters): ReadonlyMap<Node, Rendered>;
export {};
