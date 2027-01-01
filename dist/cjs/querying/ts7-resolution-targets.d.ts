import type { RawCompilerOptions } from "typescript7/sync";
import type { SnapshotFileSystem } from "../snapshot";
import { isBareSpecifier, packageNameOf } from "./module-specifiers";
import type { ModuleTarget } from "./typescript-evidence";
export { isBareSpecifier, packageNameOf };
export declare const manifestAt: (text: string | undefined) => Record<string, unknown> | undefined;
export declare const mappedPaths: (paths: RawCompilerOptions["paths"], name: string) => {
    pattern: string;
    targets: string[];
} | undefined;
export declare const capturedTarget: (files: SnapshotFileSystem, absolute: string) => ModuleTarget;
export declare const missingTarget: (files: SnapshotFileSystem, bytes: ReadonlyMap<string, string>, options: RawCompilerOptions, baseUrl: string | undefined) => (name: string, directory: string) => ModuleTarget;
