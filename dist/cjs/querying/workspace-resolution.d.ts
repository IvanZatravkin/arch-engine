import { ts, type CompilerOptions, type Project, type ResolutionHost } from "ts-morph";
import type { Limit } from "../engine/schema";
import type { SnapshotFileSystem } from "../snapshot";
export interface UncapturedLimitEntry {
    readonly path: string;
    readonly kind: "file" | "directory" | "symlink";
}
export interface WorkspaceMembershipRecord {
    readonly members: ReadonlyMap<string, string | readonly string[]> | Readonly<Record<string, string | readonly string[]>>;
    readonly ambiguous?: ReadonlySet<string> | ReadonlyMap<string, readonly string[]> | readonly string[] | Readonly<Record<string, readonly string[]>>;
    readonly inputErrors?: readonly unknown[];
}
export type WorkspaceMembershipInput = ReadonlyMap<string, readonly string[]> | ReadonlyMap<string, string> | WorkspaceMembershipRecord;
export type ResolverLimitsInput = Limit[] | readonly UncapturedLimitEntry[] | ((limit: Limit) => void) | {
    readonly omitted?: readonly UncapturedLimitEntry[];
    readonly limits?: Limit[];
    readonly onLimit?: (limit: Limit) => void;
};
export interface ResolveSpecifierOptions {
    readonly specifier: string | ts.StringLiteralLike | undefined;
    readonly importer: ts.SourceFile | string;
    readonly mode?: ts.ResolutionMode;
    readonly usage?: ts.StringLiteralLike;
    readonly redirectedReference?: ts.ResolvedProjectReference;
    readonly compilerOptions?: CompilerOptions;
}
export interface CapturedResolver {
    readonly resolveSpecifier: {
        (options: ResolveSpecifierOptions): ts.ResolvedModule | undefined | null;
        (specifier: string | ts.StringLiteralLike | undefined, importer: ts.SourceFile | string, modeOrUsage?: ts.ResolutionMode | ts.StringLiteralLike, redirectedReference?: ts.ResolvedProjectReference): ts.ResolvedModule | undefined | null;
    };
    readonly alignmentLimits: readonly Limit[];
    readonly resolutionHost: ResolutionHost;
}
export declare const withoutResourceQuery: (specifier: string) => string;
export declare const packageNameOf: (specifier: string) => string;
/** Resolution host over any file system exposing the same reads; shared by snapshots and loaded Projects. */
export declare const resolutionHostOver: (system: {
    directoryExists(p: string): boolean;
    fileExists(p: string): boolean;
    readFile(p: string): string | undefined;
    realpath(p: string): string;
}, rootDirectory: string) => ts.ModuleResolutionHost;
/** The host a loaded Project reads through; replaces `ts.sys` for compiler queries about package manifests. */
export declare const projectResolutionHost: (project: Project) => ts.ModuleResolutionHost;
/** Resolve a package only when captured workspace metadata identifies one unambiguous member. */
export declare const resolveWorkspacePackage: (specifier: string, callerOptions: CompilerOptions, host: ts.ModuleResolutionHost, mode: ts.ResolutionMode, membership: WorkspaceMembershipInput | undefined) => ts.ResolvedModule | undefined | null;
/** The same compiler-first decision is shared by checker binding and syntax observations. */
export declare const resolveModuleWithWorkspace: (specifier: string, importer: string, options: CompilerOptions, host: ts.ModuleResolutionHost, mode: ts.ResolutionMode, membership?: WorkspaceMembershipInput, redirectedReference?: ts.ResolvedProjectReference) => ts.ResolvedModule | undefined | null;
/** Use the importing file's implied format when ts-morph's standalone source lacks it. */
export declare const resolutionModeForUsage: (importer: ts.SourceFile, usage: ts.StringLiteralLike, options: CompilerOptions, host: ts.ModuleResolutionHost) => ts.ResolutionMode;
/** Create a unified captured resolver exposing site resolution, compiler host, and alignment limits. */
export declare const createCapturedResolver: (project: Project, membership?: WorkspaceMembershipInput, limits?: ResolverLimitsInput) => CapturedResolver;
/** Attach the ts-morph-supported legacy hook without assigning modes to uncertain syntax positions. */
export declare const workspaceResolutionHost: (files: SnapshotFileSystem, host: ts.ModuleResolutionHost & Partial<ResolutionHost>, onAlignmentFailure: (importer: string, specifiers: readonly string[]) => void, membership?: WorkspaceMembershipInput) => ResolutionHost;
