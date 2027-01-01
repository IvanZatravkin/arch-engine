import type { DeclRef, TypeScriptEvidence } from "../querying";
export interface OwnerAllowEntry {
    readonly file: string;
    readonly reason: string;
}
export interface OwnerRef {
    readonly file: string;
    readonly export: string;
}
export interface OwnerDeclaration {
    readonly id: string;
    readonly intent: string;
    readonly scope: readonly string[];
    readonly owner: OwnerRef;
    readonly replaces: readonly string[];
    readonly allowlist: readonly OwnerAllowEntry[];
    readonly why: string;
    readonly exclude?: readonly string[];
}
export interface OwnersManifest {
    readonly version: 1;
    readonly owners: readonly OwnerDeclaration[];
}
export interface OwnerLocation {
    readonly file: string;
    readonly line: number;
}
export type OwnerIssueKind = "missing-file" | "missing-export" | "ambiguous-export" | "unresolved-export" | "unresolved-signature" | "unresolved-replacement" | "stale-allowlist";
export interface OwnerIssue {
    readonly id: string;
    readonly kind: OwnerIssueKind;
    readonly message: string;
}
export interface OwnerFacts {
    readonly evidence?: TypeScriptEvidence;
    readonly presentFiles?: readonly string[];
    readonly uncaptured?: readonly {
        readonly path: string;
        readonly kind: string;
        readonly reason: string;
    }[];
    readonly limits?: readonly {
        readonly detail: string;
        readonly location?: {
            readonly file: string;
        };
    }[];
}
export interface ReplacedTargetResolution {
    readonly targetKeys: ReadonlySet<string>;
    readonly targetLabels: ReadonlyMap<string, string>;
    readonly importSpecifiers: ReadonlySet<string>;
    readonly unresolved: readonly string[];
}
export interface OwnerVerification {
    readonly declaration: OwnerDeclaration;
    readonly status: "ok" | "missing" | "ambiguous" | "unresolved";
    readonly signature?: string;
    readonly example?: OwnerLocation;
    readonly targetKeys: readonly string[];
    readonly issues: readonly OwnerIssue[];
}
export declare const declKey: (ref: Pick<DeclRef, "file" | "kind" | "qualifiedName" | "start">) => string;
export declare const isImportSpecifier: (call: string) => boolean;
export declare const isDeclarationFile: (filePath: string) => boolean;
export declare const isBuildOutputFile: (filePath: string) => boolean;
export declare const isTestOrStoryFile: (filePath: string) => boolean;
export declare const matchesOwnerScope: (filePath: string, entry: OwnerDeclaration) => boolean;
export declare const parseOwnersManifest: (raw: string, source?: string) => OwnersManifest;
export declare const governedFolders: (manifest: OwnersManifest) => string[];
export declare const managedArchLensFolders: (files: Readonly<Record<string, string>>) => string[];
/** Resolve each `replaces` entry strictly from declaration or resolved call facts; never guess. */
export declare const resolveReplacedTargets: (evidence: TypeScriptEvidence, entry: OwnerDeclaration) => ReplacedTargetResolution;
export declare const verifyOwners: (facts: OwnerFacts, manifest: OwnersManifest) => OwnerVerification[];
