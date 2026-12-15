import { Project, type CompilerOptions, type ResolutionHostFactory } from "ts-morph";
import { SnapshotFileSystem, type SnapshotInput } from "../snapshot";
import type { SourceModuleInput } from "./index";
export interface OpenCapturedProjectOptions {
    readonly autoDetectConfig?: boolean;
    readonly compilerOptions?: CompilerOptions;
    readonly excludePaths?: readonly string[];
    readonly excludedDirectories?: readonly string[];
    readonly globs?: readonly string[];
    readonly mode?: "review";
    readonly onConfigDiagnostics?: (diagnostics: readonly string[]) => void;
    readonly resolutionHost?: ResolutionHostFactory;
    readonly review?: boolean;
    readonly sourceModules?: readonly SourceModuleInput[];
    readonly supportPaths?: readonly string[];
    readonly tsConfigFilePath?: string;
    readonly tsconfig?: string;
}
export interface CapturedProject {
    readonly diagnostics: readonly string[];
    readonly options: CompilerOptions;
    readonly project: Project;
}
/** Open a single captured options-only Project over the snapshot host with deterministic root registration. */
export declare const openCapturedProject: (snapshot: SnapshotFileSystem | SnapshotInput, options?: OpenCapturedProjectOptions) => CapturedProject;
/** Load only selected modules; config/source paths must remain inside the snapshot root. */
export declare const loadQueryProject: (files: SnapshotFileSystem, tsConfigFilePath: string | undefined, sourceModules: readonly SourceModuleInput[], compilerOptions?: CompilerOptions, review?: boolean, onConfigDiagnostics?: (diagnostics: readonly string[]) => void) => Project;
/** Register explicit captured support sources individually, retaining the project when one path is unavailable. */
export declare const registerQuerySources: (files: SnapshotFileSystem, project: Project, sourcePaths: readonly string[]) => readonly {
    readonly file: string;
    readonly detail: string;
}[];
