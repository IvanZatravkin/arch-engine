import { type Node, type SourceFile } from "typescript7/ast";
import { type API, type ModuleResolver, type Program, type RawCompilerOptions, type ResolutionMode, type Snapshot } from "typescript7/sync";
import type { SnapshotFileSystem } from "../snapshot";
import type { SourceTreeFacts } from "./source-tree-facts";
import type { DependencyInputs } from "./ts7-dependency-view";
import type { ModuleTarget } from "./typescript-evidence";
interface ResolutionLimit {
    readonly file: string;
    readonly detail: string;
}
interface ResolutionPlan {
    readonly options: RawCompilerOptions;
    readonly moduleResolver: ModuleResolver;
    readonly limits: readonly ResolutionLimit[];
    readonly limitsFor: (imports: SourceTreeFacts["externalImports"]) => readonly ResolutionLimit[];
    readonly resolveFrom: (file: string, name: string, mode: ResolutionMode) => ModuleTarget;
    readonly bind: (program: Program, sources: ReadonlyMap<string, SourceFile>) => (literal: Node) => ModuleTarget;
}
export declare const createTs7Resolver: (api: API, snapshot: Snapshot, files: SnapshotFileSystem, bytes: ReadonlyMap<string, string>, options: RawCompilerOptions, baseUrl: string | undefined, dispose: (release: () => void) => void, dependencies?: DependencyInputs) => ResolutionPlan;
export {};
