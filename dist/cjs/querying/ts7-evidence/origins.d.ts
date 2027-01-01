import type { Node } from "typescript7/ast";
import type { DeclarationRef, SourceDeclarationKind } from "../source-tree-facts";
import type { QuerySession } from "../ts7-session";
import type { DeclRef } from "../typescript-evidence";
import type { Index } from "./declarations";
import { type Answers } from "./semantics";
import { type Site } from "./sites";
interface Origin {
    readonly selected?: Node;
    readonly target?: Node;
    readonly candidates?: readonly Node[];
    readonly reason?: string;
}
export interface DynamicKey {
    readonly names?: ReadonlySet<string>;
}
export declare function dynamicCalls(session: QuerySession, sites: readonly Site[]): Map<Site, DynamicKey>;
export declare function originFor(site: Site, answers: Answers, index: Index, dynamic: DynamicKey | undefined): Origin;
export interface SiteResolution {
    readonly index: Index;
    readonly answers: Answers;
    readonly sitesByNode: ReadonlyMap<Node, Site>;
    readonly dynamic: ReadonlyMap<Site, DynamicKey>;
}
export declare const sourceKindOf: (kind: DeclRef["kind"]) => SourceDeclarationKind;
export declare const toDeclarationRef: ({ file, name, kind, qualifiedName }: DeclRef) => DeclarationRef;
export declare const createSiteResolution: (index: Index, sites: readonly Site[], answers: Answers, dynamic: ReadonlyMap<Site, DynamicKey>) => SiteResolution;
export declare function resolvedTarget(node: Node, { index, answers, sitesByNode, dynamic }: SiteResolution): Node | undefined;
export {};
