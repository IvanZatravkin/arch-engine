import { type Node, type SourceFile } from "typescript7/ast";
import { API, type Checker, type Program, type RawCompilerOptions, type ResolutionMode } from "typescript7/sync";
import type { SnapshotFileSystem } from "../snapshot";
import type { SourceModuleInput } from "./source-tree-facts";
import type { ModuleTarget } from "./typescript-evidence";
import { createTs7Resolver } from "./ts7-resolution";
export interface Ts7HostInput {
    readonly files: SnapshotFileSystem;
    readonly sourceModules: readonly SourceModuleInput[];
    readonly tsconfig?: string;
    readonly compilerOptions?: object;
    readonly review: boolean;
    readonly importsOnly?: boolean;
    readonly requireValidConfig?: boolean;
    readonly supportPaths: readonly string[];
    readonly declarationPaths: readonly string[];
}
export interface Ts7Host {
    readonly files: SnapshotFileSystem;
    readonly api: API;
    readonly program: Program;
    readonly checker: Checker;
    readonly sources: ReadonlyMap<string, SourceFile>;
    readonly options: RawCompilerOptions;
    readonly configuredFiles: readonly string[];
    readonly isDependency: (source: SourceFile) => boolean;
    readonly dependencyPathOf: (source: SourceFile) => string | undefined;
    readonly syntaxFor: (file: string) => SourceFile | undefined;
    readonly resolveFrom: (file: string, name: string, mode: ResolutionMode) => ModuleTarget;
    readonly resolutionOf: (literal: Node) => ModuleTarget;
    readonly isLibrary: (source: SourceFile) => boolean;
    readonly diagnostics: readonly string[];
    readonly syntacticDiagnostics: readonly string[];
    readonly supportFailures: readonly {
        file: string;
        detail: string;
    }[];
    readonly resolutionLimits: readonly {
        file: string;
        detail: string;
    }[];
    readonly resolutionLimitsFor: ReturnType<typeof createTs7Resolver>["limitsFor"];
    readonly baseUrlCompatibility?: "typescript-5.9";
    readonly configError?: string;
}
export declare const acquireTs7Host: (input: Ts7HostInput) => {
    host: Ts7Host;
    close(): void;
};
export declare const withTs7Host: <T>(input: Ts7HostInput, run: (host: Ts7Host) => T) => T;
