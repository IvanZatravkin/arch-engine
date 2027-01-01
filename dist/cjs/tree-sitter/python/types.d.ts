import type { Node } from "web-tree-sitter";
import type { CallResolutionReason, Entity, Relation } from "../../engine/schema";
export interface PyImportEntry {
    readonly kind: "import" | "from" | "star";
    /** Matches the emitted import-site span as `startLine:startColumn:endLine:endColumn`. */
    readonly siteKey: string;
    /** Zero for absolute imports; positive for relative imports. */
    readonly dots: number;
    readonly modulePath: string;
    readonly importedName?: string;
    readonly alias?: string;
    /** The local binding; an unaliased dotted import binds its first segment. */
    readonly boundName: string;
    /** The complete path written by an `import` statement. */
    readonly fullModulePath: string;
    /** `module` or the containing function/lambda scope id. */
    readonly scopeId: string;
    readonly conditional: boolean;
    /** Statement order within the scope. */
    readonly order: number;
}
export interface PyScopeBinding {
    readonly name: string;
    readonly kind: "def" | "class" | "param" | "assign" | "loop" | "import" | "del";
    readonly conditional: boolean;
    readonly order: number;
    readonly startLine: number;
    readonly startColumn: number;
}
export interface PyScope {
    /** `module`, or a scope id prefixed by `fn`, `class`, `comp`, or `lambda` and its span. */
    readonly id: string;
    readonly kind: "module" | "function" | "class" | "comprehension" | "lambda";
    readonly parentId: string | null;
    readonly bindings: readonly PyScopeBinding[];
    readonly globals: readonly string[];
    readonly nonlocals: readonly string[];
    /** -1 when the scope has no star import. */
    readonly lastStarImportOrder: number;
}
export interface PyCallSiteMeta {
    /** Matches the emitted call-site span as `startLine:startColumn:endLine:endColumn`. */
    readonly siteKey: string;
    readonly scopeId: string;
    /** Statement order when the call runs during module initialization. */
    readonly order?: number;
    readonly calleeKind: "bare" | "attribute" | "dynamic";
    /** Bare name, pure attribute chain, or empty for a dynamic callee. */
    readonly chain: readonly string[];
    readonly text: string;
}
export interface PyExtractedFile {
    readonly file: string;
    readonly imports: readonly PyImportEntry[];
    readonly scopes: readonly PyScope[];
    readonly calls: readonly PyCallSiteMeta[];
}
export interface PyScopesAndCalls {
    readonly scopes: readonly PyScope[];
    readonly calls: readonly PyCallSiteMeta[];
    readonly scopeIdOf: (node: Node) => string;
}
export type ExtractPythonImports = (rootNode: Node, file: string, scopeIdOf: (node: Node) => string) => readonly PyImportEntry[];
export type ExtractPythonScopesAndCalls = (rootNode: Node, file: string) => PyScopesAndCalls;
export type DiscoverPythonRoots = (files: Readonly<Record<string, string>>) => readonly string[];
export interface PyPathIndex {
    readonly files: ReadonlySet<string>;
    readonly pythonDirectories: ReadonlySet<string>;
    readonly sortedPaths: readonly string[];
}
export type FindOutOfRootHint = (headName: string, files: Readonly<Record<string, string>>, roots: readonly string[], pathIndex?: PyPathIndex) => string | undefined;
export type PyModuleTarget = {
    readonly kind: "module";
    readonly file: string;
    readonly isPackage: boolean;
    readonly rootKind?: "script-folder";
} | {
    readonly kind: "namespace";
    readonly dir: string;
    readonly rootKind?: "script-folder";
} | {
    readonly kind: "external";
    readonly specifier: string;
} | {
    readonly kind: "ambiguous";
    readonly detail: string;
    readonly candidateCount: number;
} | {
    readonly kind: "unresolved";
    readonly detail: string;
};
export type PyResolvedSymbol = {
    readonly outcome: "resolved";
    readonly targetFile: string;
    readonly targetName: string;
    readonly entityId: string;
    readonly qualifiedName?: string;
} | {
    readonly outcome: "external";
    readonly specifier: string;
} | {
    readonly outcome: "failed";
    readonly reason: Exclude<CallResolutionReason, "external" | "builtin" | "dispatch">;
    readonly detail: string;
    readonly candidateCount?: number;
};
interface PyBoundImportBase {
    readonly scopeId: string;
    readonly boundName: string;
}
export type PyBoundImport = (PyBoundImportBase & {
    readonly kind: "from-symbol";
    readonly symbol: PyResolvedSymbol;
}) | (PyBoundImportBase & {
    readonly kind: "module";
    readonly target: PyModuleTarget;
    /** Remaining dotted path segments after the locally bound name. */
    readonly prefixSegments: readonly string[];
}) | (PyBoundImportBase & {
    readonly kind: "conditional";
    readonly detail: string;
}) | (PyBoundImportBase & {
    readonly kind: "reassigned";
    readonly detail: string;
}) | (PyBoundImportBase & {
    readonly kind: "ambiguous";
    readonly detail: string;
    readonly candidateCount: number;
}) | (PyBoundImportBase & {
    readonly kind: "external";
    readonly prefixSegments: readonly string[];
    readonly specifier: string;
}) | (PyBoundImportBase & {
    readonly kind: "unresolved";
    readonly detail: string;
});
export interface PyResolvedImportIndex {
    readonly file: string;
    readonly bindings: readonly PyBoundImport[];
    resolveModuleMember(moduleFile: string, memberName: string): PyResolvedSymbol;
    resolveModulePath(dots: number, modulePath: string, fromFile: string): PyModuleTarget;
}
export interface ResolvePythonImportsInput {
    readonly files: Readonly<Record<string, string>>;
    readonly extractedByFile: ReadonlyMap<string, PyExtractedFile>;
    readonly modulesByFile: ReadonlyMap<string, Entity>;
    readonly declarationsByFile: ReadonlyMap<string, readonly Entity[]>;
    readonly provider: string;
}
export interface ResolvePythonImportsOutput {
    readonly relations: readonly Relation[];
    readonly resolvedImports: ReadonlyMap<string, PyResolvedImportIndex>;
}
export type ResolvePythonImports = (input: ResolvePythonImportsInput) => ResolvePythonImportsOutput;
export interface ResolvePythonCallsInput {
    readonly extractedByFile: ReadonlyMap<string, PyExtractedFile>;
    readonly resolvedImports: ReadonlyMap<string, PyResolvedImportIndex>;
    readonly entitiesByFile: ReadonlyMap<string, readonly Entity[]>;
    readonly siteEntitiesByFile: ReadonlyMap<string, readonly Entity[]>;
    readonly provider: string;
}
export type ResolvePythonCalls = (input: ResolvePythonCallsInput) => readonly Relation[];
export declare const pySpanKey: (startLine: number, startColumn: number, endLine: number, endColumn: number) => string;
export {};
