/** Purpose: Canonical TypeScript review evidence and per-collection identity contracts. */
import type { Node, SourceFile } from "typescript7/ast";
import type { SourceTreeFacts } from "./source-tree-facts";
import type { QuerySession } from "./ts7-session";
export type Source = SourceFile;
export type CompilerNode = Node;
export interface Span {
    readonly file: string;
    readonly line: number;
    readonly column: number;
    readonly endLine: number;
    readonly endColumn: number;
    readonly start: number;
    readonly end: number;
}
export type DeclarationKind = "function" | "class" | "method" | "constructor" | "variable" | "interface" | "type" | "enum" | "property" | "namespace";
/** Declaration occurrence identity. Offsets are UTF-16, zero-based and half-open. */
export interface DeclRef {
    readonly file: string;
    readonly start: number;
    readonly kind: DeclarationKind;
    readonly name: string;
    readonly qualifiedName: string;
}
export interface DeclarationEvidence {
    readonly ref: DeclRef;
    readonly location: Span;
    readonly owner?: DeclRef;
    readonly component?: true;
    readonly callable?: true;
    readonly typeOnly?: true;
    readonly signature: string;
    readonly signatureEvidence: readonly {
        readonly location: Span;
        readonly basis: "declared" | "compiler";
        readonly status: "available" | "unavailable";
        readonly detail?: string;
    }[];
    readonly fingerprint: string;
}
export interface ModuleTarget {
    readonly state: "internal" | "external" | "local-missing" | "unclassified" | "dynamic" | "uncaptured";
    readonly file?: string;
    readonly candidates?: readonly string[];
    readonly reason?: string;
}
export interface ModuleObservation {
    readonly kind: "import" | "type-import" | "reexport";
    readonly span: Span;
    readonly owner?: DeclRef;
    readonly specifier?: string;
    readonly text: string;
    readonly fingerprint: string;
    readonly target: ModuleTarget;
    readonly requireIsShadowed?: true;
}
export interface SymbolObservation {
    readonly kind: "call" | "construct" | "reference" | "type-reference" | "heritage" | "jsx";
    readonly span: Span;
    readonly owner?: DeclRef;
    readonly operand: string;
    readonly text: string;
    readonly fingerprint: string;
    readonly target?: DeclRef;
    readonly candidates?: readonly Span[];
    readonly selectedSignature?: Span;
    readonly reason?: string;
    readonly externalPackage?: string;
    readonly requireIsShadowed?: true;
    readonly route?: {
        readonly specifier: string;
        readonly entryFile?: string;
        readonly implementationFile?: string;
        readonly via: "local" | "direct" | "reexport" | "external" | "unknown";
    };
}
export interface TypeScriptEvidence {
    readonly modules: readonly {
        readonly file: string;
        readonly lines: number;
        readonly semanticFingerprint: string;
        readonly exports: readonly {
            readonly name: string;
            readonly target?: DeclRef;
            readonly location?: Span;
            readonly typeOnly?: boolean;
            readonly signature: string | null;
            readonly signatureEvidence?: DeclarationEvidence["signatureEvidence"][number];
        }[];
    }[];
    readonly declarations: readonly DeclarationEvidence[];
    readonly moduleSites: readonly ModuleObservation[];
    readonly symbolSites: readonly SymbolObservation[];
    readonly dynamicBoundaries: readonly {
        readonly span: Span;
        readonly owner?: DeclRef;
        readonly label: string;
        readonly workerEntry?: {
            readonly specifier: string;
        } | null;
    }[];
    readonly diagnostics: readonly string[];
    readonly baseUrlCompatibility?: "typescript-5.9";
}
/** Optional richer evidence on the existing source-tree fact. */
export interface ReviewSourceTree extends SourceTreeFacts {
    readonly typescriptEvidence?: TypeScriptEvidence;
}
/** Per-collection TypeScript identities. Compiler objects stay out of serialized facts. */
export interface TypeScriptCollection {
    readonly session: QuerySession;
    readonly tree: ReviewSourceTree;
    readonly declarationAt: (node: unknown) => DeclRef | undefined;
    readonly relative: (compilerPath: string) => string | undefined;
    readonly pathOf: (source: Source) => string | undefined;
    readonly sourceFor: (path: string) => Source | undefined;
    readonly positionOf: (node: CompilerNode) => Span;
    readonly syntacticDiagnostics: readonly string[];
}
