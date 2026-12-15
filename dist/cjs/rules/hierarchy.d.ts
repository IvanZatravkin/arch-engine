import { type ArchitectureRule } from "../core";
type BranchDerivation = "directory" | "top-level-module";
interface HierarchyPolicy {
    readonly allowedRuntimeDependencies?: readonly {
        readonly source: string;
        readonly targets: readonly string[];
    }[];
    readonly branches?: BranchDerivation;
    readonly crossBranchGuidance?: {
        readonly why: string;
        readonly how: string;
    };
    readonly moduleFor?: (filePath: string) => {
        readonly owner: string;
        readonly publicEntry: boolean;
    } | undefined;
    readonly roleFor?: (filePath: string) => string | undefined;
    readonly sourceRoots: readonly string[];
}
/** Return the Rust top-level module under sourceRoot, or undefined for a crate root or an outside file. */
declare const topLevelModule: (sourceRoot: string, filePath: string) => string | undefined;
/** Build hierarchy findings for production runtime edges, leaving branch and dependency policy to the caller. */
export declare const hierarchyFindings: (policy: HierarchyPolicy) => ArchitectureRule;
export { topLevelModule };
export type { BranchDerivation, HierarchyPolicy };
