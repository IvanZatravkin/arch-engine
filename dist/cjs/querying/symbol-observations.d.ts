import { Node, type SourceFile } from "ts-morph";
import type { DeclRef, SymbolObservation } from "./typescript-evidence";
type Route = NonNullable<SymbolObservation["route"]>;
export type ObservedSymbol = SymbolObservation & {
    readonly requireIsShadowed?: true;
};
export interface SymbolObservationOptions {
    readonly rootDirectory: string;
    readonly declarationFor: (node: Node) => DeclRef | undefined;
    readonly print: (node: Node) => string;
    readonly fingerprint: (text: string) => string;
    readonly routeFor?: (operand: Node, target: Node | undefined) => Route | undefined;
}
/**
 * Captures resolved and unresolved sites together. Targets are emitted only from checker
 * declarations registered by this run; spelling alone never binds an unresolved local.
 */
export declare const collectSymbolObservations: (sourceFiles: Iterable<SourceFile>, options: SymbolObservationOptions) => ObservedSymbol[];
export {};
