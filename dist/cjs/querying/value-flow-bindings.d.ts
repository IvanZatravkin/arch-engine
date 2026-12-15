/** Purpose: Resolve local bindings that preserve configured call-result provenance. */
import { Node as MorphNode, type SourceFile } from "ts-morph";
type MemberOrigins = ReadonlyMap<string, ReadonlySet<string>>;
type MutableMemberOrigins = Map<string, Set<string>>;
type ValueBindings = {
    readonly objects: Map<MorphNode, MutableMemberOrigins>;
    readonly values: Map<MorphNode, Set<string>>;
};
declare const valueOrigins: (node: MorphNode | undefined, bindings: ValueBindings, calls: ReadonlyMap<number, MemberOrigins>) => Set<string>;
declare const propagateValueBindings: (source: SourceFile, bindings: ValueBindings, calls: ReadonlyMap<number, MemberOrigins>) => void;
declare const objectProperties: (node: MorphNode, bindings: ValueBindings, calls: ReadonlyMap<number, MemberOrigins>, seen?: Set<MorphNode<import("ts-morph").ts.Node>>) => readonly {
    readonly name: string;
    readonly origins: ReadonlySet<string>;
}[];
export { objectProperties, propagateValueBindings, valueOrigins };
export type { MemberOrigins, MutableMemberOrigins, ValueBindings };
