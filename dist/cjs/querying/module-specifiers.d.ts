/** Purpose: Interpret captured dependency names and report unresolved imports across compiler versions. */
import type { SnapshotFileSystem } from "../snapshot";
export declare const isBareSpecifier: (specifier: string) => boolean;
export declare const packageNameOf: (specifier: string) => string;
export declare const dependencyNames: (manifest: Record<string, unknown> | undefined) => ReadonlySet<string>;
/**
 * Read dependency names from the snapshot root's package.json.
 * Includes dependencies, dev/peer/optional dependencies; an absent manifest yields
 * an empty set. JSON errors propagate; results are not cached.
 */
export declare const declaredPackageNames: (files: SnapshotFileSystem) => ReadonlySet<string>;
export declare const resolutionFailure: (consumer: string, specifier: string | undefined) => never;
