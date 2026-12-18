/** Purpose: Shared ModNode prefix walker, imported-origin lookup, and site/limit helpers for Rust use resolution. */
import { type ConsumerEdgeFact } from "../querying";
import type { RustUseSiteFact } from "../querying/source-tree-facts";
import type { RustCrateInput, RustCrateUseDependency } from "./modules";
import type { ModNode } from "./use-tree";
export type UseOutcome = {
    readonly kind: "local";
    readonly target: ModNode;
    readonly isModuleTarget: boolean;
    readonly itemName?: string;
} | {
    readonly kind: "unverified";
    readonly target: ModNode;
    readonly moduleId: string;
    readonly name: string;
} | {
    readonly kind: "external";
} | {
    readonly kind: "unresolved";
    readonly reason?: string;
};
export type PrefixOutcome = {
    readonly kind: "outcome";
    readonly outcome: UseOutcome;
} | {
    readonly kind: "module";
    readonly current: ModNode;
    readonly rem: readonly string[];
} | {
    readonly kind: "imported-item";
    readonly target: ModNode;
    readonly name: string;
    readonly unverified?: boolean;
    readonly rem: readonly string[];
};
export interface UseResolutionContext {
    readonly modNodes: ReadonlyMap<string, ModNode>;
    readonly crateByManifest: ReadonlyMap<string, RustCrateInput>;
    readonly libRootByManifest: ReadonlyMap<string, ModNode>;
    readonly rootMacros: ReadonlyMap<string, ReadonlySet<string>>;
    readonly dependencies: readonly RustCrateUseDependency[];
    readonly crates: readonly RustCrateInput[];
    readonly throwOnRootSuper: boolean;
}
export declare const BUILTIN_CRATES: Set<string>;
export declare const crateIdent: (id: string) => string;
export declare const createUseResolutionContext: (modNodes: ReadonlyMap<string, ModNode>, dependencies: readonly RustCrateUseDependency[], crates: readonly RustCrateInput[], throwOnRootSuper: boolean) => UseResolutionContext;
export declare const resolveImportedOrigin: (modNodes: ReadonlyMap<string, ModNode>, startMod: ModNode, startName: string) => {
    itemName: string;
    origin: ModNode;
    unverified?: undefined;
} | {
    itemName: string;
    origin: ModNode;
    unverified: boolean;
} | undefined;
export declare const resolveModulePrefix: (ctx: UseResolutionContext, mod: ModNode, segs: readonly string[], scopeKey?: string) => PrefixOutcome;
export declare const recordResolvedImport: (mod: ModNode, localName: string, pub: boolean, moduleScope: boolean, scopeKey: string, res: Extract<UseOutcome, {
    readonly kind: "local" | "unverified" | "external";
}>) => boolean;
export interface UseEmissionSink {
    readonly limits: {
        readonly file: string;
        readonly line: number;
        readonly detail: string;
    }[];
    readonly seenLimits: Set<string>;
    readonly useSites: Map<string, RustUseSiteFact>;
    readonly edges: Map<string, ConsumerEdgeFact>;
}
export declare const recordUseLimit: (sink: UseEmissionSink, file: string, line: number, detail: string) => void;
export declare const recordUseSite: (sink: UseEmissionSink, site: RustUseSiteFact) => void;
