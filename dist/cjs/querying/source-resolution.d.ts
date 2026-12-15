import { ts, type Project } from "ts-morph";
import type { SnapshotFileSystem } from "../snapshot";
import { createCapturedResolver, packageNameOf, projectResolutionHost, workspaceResolutionHost, type WorkspaceMembershipInput } from "./workspace-resolution";
import type { ModuleTarget } from "./typescript-evidence";
type CompilerOptions = ReturnType<Project["getCompilerOptions"]>;
/**
 * Read dependency names from the snapshot root's package.json.
 * Includes dependencies, dev/peer/optional dependencies; an absent manifest yields
 * an empty set. JSON errors propagate; results are not cached.
 */
declare const declaredPackageNames: (files: SnapshotFileSystem) => ReadonlySet<string>;
export declare const isBareSpecifier: (specifier: string) => boolean;
export declare const externalPackageName: (specifier: string, resolved: string | undefined, root: string) => string | undefined;
declare const canonicalPath: (files: SnapshotFileSystem, value: string) => string;
export declare const moduleResolutionHost: (files: SnapshotFileSystem) => ts.ModuleResolutionHost;
export declare const moduleResolutionHostWithOmissions: (files: SnapshotFileSystem, rootDirectory: string) => ts.ModuleResolutionHost;
export declare const resolutionFailure: (consumer: string, specifier: string | undefined) => never;
interface ConsumerResolutionInput {
    compilerOptions: CompilerOptions;
    declaredPackages: ReadonlySet<string>;
    files: SnapshotFileSystem;
    importer: ts.SourceFile;
    specifier: ts.StringLiteralLike | undefined;
    rootDirectory?: string;
    membership?: WorkspaceMembershipInput;
}
/** A null target marks a local or nonliteral resolution failure. Undefined denotes a bare external. */
export declare const resolveModuleTarget: ({ compilerOptions, declaredPackages, files, importer, specifier, rootDirectory, membership, }: ConsumerResolutionInput, host?: ts.ModuleResolutionHost) => string | undefined | null;
/** Resolve a literal from its owning project. Unresolved local and nonliteral targets throw. */
declare const resolveConsumerTarget: ({ consumer, ...input }: ConsumerResolutionInput & {
    consumer: string;
}) => string | undefined;
/** Whether a captured file sits at this path under any suffix the compiler tries. */
export declare const isCapturedFile: (inventory: ReadonlySet<string>, candidate: string) => boolean;
/** A `?query` or `#fragment` belongs to the specifier, so the literal path wins when it is captured. */
export declare const missingPlainSpecifier: (specifier: string, importerDirectory: string, root: string, isCaptured: (candidate: string) => boolean) => string;
/** A bare name recorded as ambiguous among workspace members names its member directories as candidates. */
export declare const ambiguousWorkspaceTarget: (specifier: string, ambiguous: ReadonlyMap<string, readonly string[]>) => ModuleTarget | undefined;
export { canonicalPath, createCapturedResolver, declaredPackageNames, packageNameOf, projectResolutionHost, resolveConsumerTarget, workspaceResolutionHost, };
export type { CapturedResolver, ResolveSpecifierOptions, ResolverLimitsInput, UncapturedLimitEntry, WorkspaceMembershipInput, WorkspaceMembershipRecord, } from "./workspace-resolution";
