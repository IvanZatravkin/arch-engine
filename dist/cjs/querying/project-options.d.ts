import { ts, type CompilerOptions } from "ts-morph";
import type { SnapshotFileSystem } from "../snapshot";
export interface QueryProjectOptions {
    readonly compilerOptions: CompilerOptions;
    readonly diagnostics: readonly string[];
}
export interface CapturedConfigRead {
    readonly config: Record<string, unknown>;
    readonly configPath: string;
    readonly error?: string;
}
export declare const NO_INPUTS_DIAGNOSTIC_CODE = 18003;
export declare const isDeclarationFile: (filePath: string) => boolean;
export declare const isExcludedPath: (relativePath: string, excludePaths: readonly string[]) => boolean;
export declare const detectCapturedConfig: (files: SnapshotFileSystem) => string | undefined;
/** Hide excluded paths from both directory enumeration and compiler host lookups. */
export declare const scopeSnapshotFileSystem: (files: SnapshotFileSystem, excludePaths?: readonly string[]) => SnapshotFileSystem;
/** Validate and read one captured TypeScript/JavaScript config file without touching disk. */
export declare const readCapturedConfig: (files: SnapshotFileSystem, tsconfigFilePath: string, host?: ts.ModuleResolutionHost) => CapturedConfigRead;
/** Config extends, relative paths, and file discovery all resolve against this captured root. */
export declare const queryProjectOptions: (files: SnapshotFileSystem, tsconfigFilePath?: string, compilerOptions?: CompilerOptions, review?: boolean) => QueryProjectOptions;
