import type { RawCompilerOptions } from "typescript7/sync";
import { type CodebaseModel, type FactQuery, type SourceModuleKind } from "../querying";
import { SnapshotFileSystem, type CaptureOptions, type SnapshotInput } from "../snapshot";
import type { ArchitectureFinding, ArchitectureRule } from "./index";
interface ArchitectureConfig {
    /** Defaults to true. Disabling only omits CommonJS require/import-equals observations. */
    readonly collectCommonJs?: boolean;
    readonly includeDeclarationSignatures?: boolean;
    readonly includeEndPositions?: boolean;
    readonly includeHeritageKinds?: boolean;
    readonly includeNestedDeclarations?: boolean;
    readonly includeOutOfScopeEdges?: boolean;
    readonly includeResourceEdges?: boolean;
    readonly includeSymbolRelations?: boolean;
    readonly includeTypeImportEdges?: boolean;
    /** Limits (unresolved imports, uncaptured files) are recorded as facts unless `strict` asks for the legacy throw. */
    readonly compat?: {
        readonly strict?: boolean;
    };
    /** Byte limits for a directory capture; over a limit a file is left out and recorded in `model.provenance.limits`. */
    readonly captureLimits?: Pick<CaptureOptions, "maxFileBytes" | "maxTotalBytes">;
    /** "installed" gives the compiler a read-only view of installed package types; the default reads the snapshot alone. */
    readonly dependencyTypes?: "installed";
    readonly queries: readonly FactQuery<unknown>[];
    readonly tsConfigFilePath?: string;
    readonly compilerOptions?: RawCompilerOptions & {
        readonly pathsBasePath?: string;
    };
    readonly excludedDirectories?: readonly string[];
    readonly sourceGlobs: readonly string[];
    readonly sourceRoots: readonly string[];
    readonly layers: readonly {
        name: string;
        path: string;
    }[];
    readonly moduleKind: (filePath: string) => SourceModuleKind;
    readonly rules: readonly ArchitectureRule[];
}
declare const collectArchitectureFacts: (input: string | SnapshotInput | SnapshotFileSystem, config: ArchitectureConfig) => CodebaseModel;
declare const runArchitecture: (input: string | SnapshotInput | SnapshotFileSystem, config: ArchitectureConfig) => readonly ArchitectureFinding[];
export { collectArchitectureFacts, runArchitecture };
export type { ArchitectureConfig };
