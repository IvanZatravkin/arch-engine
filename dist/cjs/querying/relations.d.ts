import type { ConsumerEdgeFact, SourceTreeFacts } from "./index";
export declare const isWithin: (pathName: string, directory: string) => boolean;
export declare class GraphRelations {
    private readonly directories;
    private readonly edges;
    constructor(tree: SourceTreeFacts);
    stronglyConnectedComponents(edges?: readonly ConsumerEdgeFact[]): readonly {
        readonly modules: readonly string[];
        readonly witness: readonly ConsumerEdgeFact[];
    }[];
    children(directory: string): readonly string[];
    parent(directory: string): string | undefined;
    ancestors(directory: string): readonly string[];
    descendants(directory: string): readonly string[];
    siblings(directory: string): readonly string[];
    commonAncestor(left: string, right: string): string | undefined;
    dependencies(filePath: string, includeTypeOnly?: boolean): readonly string[];
    dependents(filePath: string, includeTypeOnly?: boolean): readonly string[];
    reachable(filePath: string, direction?: "dependencies" | "dependents"): readonly string[];
    private targets;
    private sources;
}
