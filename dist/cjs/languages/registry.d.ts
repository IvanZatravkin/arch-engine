export type LanguageCollectorKind = "typescript" | "rust" | "wgsl" | "yaml" | "tree-sitter" | "none";
export interface GrammarAssetMetadata {
    readonly id: string;
    readonly language: string;
    readonly packageName: string;
    readonly version: string;
    readonly upstreamTag: string;
    readonly licence: "MIT" | "Apache-2.0" | "BSD-2-Clause" | "BSD-3-Clause";
    readonly copyright: string;
    readonly wasmFile: string;
    readonly sha256: string;
    readonly abiVersion: number;
}
export interface LanguageEntry {
    readonly id: string;
    readonly displayName: string;
    readonly extensions: readonly string[];
    readonly sourceGlobs: readonly string[];
    readonly collector: LanguageCollectorKind;
    readonly grammar?: GrammarAssetMetadata;
    readonly bareCallsAmbiguous?: boolean;
}
export declare const RUST_GRAMMAR_ASSET: GrammarAssetMetadata;
export declare const PYTHON_GRAMMAR_ASSET: GrammarAssetMetadata;
export declare const GO_GRAMMAR_ASSET: GrammarAssetMetadata;
export declare const RUBY_GRAMMAR_ASSET: GrammarAssetMetadata;
export declare const LANGUAGE_REGISTRY: readonly [{
    grammar?: GrammarAssetMetadata;
    bareCallsAmbiguous?: boolean;
    collector: "typescript";
    displayName: string;
    extensions: readonly string[];
    id: "typescript";
    sourceGlobs: readonly string[];
}, {
    grammar?: GrammarAssetMetadata;
    bareCallsAmbiguous?: boolean;
    collector: "rust";
    displayName: string;
    extensions: readonly string[];
    id: "rust";
    sourceGlobs: readonly string[];
}, {
    grammar?: GrammarAssetMetadata;
    bareCallsAmbiguous?: boolean;
    collector: "wgsl";
    displayName: string;
    extensions: readonly string[];
    id: "wgsl";
    sourceGlobs: readonly string[];
}, {
    grammar?: GrammarAssetMetadata;
    bareCallsAmbiguous?: boolean;
    collector: "yaml";
    displayName: string;
    extensions: readonly string[];
    id: "yaml";
    sourceGlobs: readonly string[];
}, {
    grammar?: GrammarAssetMetadata;
    bareCallsAmbiguous?: boolean;
    collector: "tree-sitter";
    displayName: string;
    extensions: readonly string[];
    id: "python";
    sourceGlobs: readonly string[];
}, {
    grammar?: GrammarAssetMetadata;
    bareCallsAmbiguous?: boolean;
    collector: "tree-sitter";
    displayName: string;
    extensions: readonly string[];
    id: "go";
    sourceGlobs: readonly string[];
}, {
    grammar?: GrammarAssetMetadata;
    bareCallsAmbiguous?: boolean;
    collector: "tree-sitter";
    displayName: string;
    extensions: readonly string[];
    id: "ruby";
    sourceGlobs: readonly string[];
}, {
    grammar?: GrammarAssetMetadata;
    bareCallsAmbiguous?: boolean;
    collector: "none";
    displayName: string;
    extensions: readonly string[];
    id: "c";
    sourceGlobs: readonly string[];
}, {
    grammar?: GrammarAssetMetadata;
    bareCallsAmbiguous?: boolean;
    collector: "none";
    displayName: string;
    extensions: readonly string[];
    id: "cpp";
    sourceGlobs: readonly string[];
}, {
    grammar?: GrammarAssetMetadata;
    bareCallsAmbiguous?: boolean;
    collector: "none";
    displayName: string;
    extensions: readonly string[];
    id: "csharp";
    sourceGlobs: readonly string[];
}, {
    grammar?: GrammarAssetMetadata;
    bareCallsAmbiguous?: boolean;
    collector: "none";
    displayName: string;
    extensions: readonly string[];
    id: "java";
    sourceGlobs: readonly string[];
}, {
    grammar?: GrammarAssetMetadata;
    bareCallsAmbiguous?: boolean;
    collector: "none";
    displayName: string;
    extensions: readonly string[];
    id: "kotlin";
    sourceGlobs: readonly string[];
}, {
    grammar?: GrammarAssetMetadata;
    bareCallsAmbiguous?: boolean;
    collector: "none";
    displayName: string;
    extensions: readonly string[];
    id: "swift";
    sourceGlobs: readonly string[];
}, {
    grammar?: GrammarAssetMetadata;
    bareCallsAmbiguous?: boolean;
    collector: "none";
    displayName: string;
    extensions: readonly string[];
    id: "php";
    sourceGlobs: readonly string[];
}, {
    grammar?: GrammarAssetMetadata;
    bareCallsAmbiguous?: boolean;
    collector: "none";
    displayName: string;
    extensions: readonly string[];
    id: "shell";
    sourceGlobs: readonly string[];
}, {
    grammar?: GrammarAssetMetadata;
    bareCallsAmbiguous?: boolean;
    collector: "none";
    displayName: string;
    extensions: readonly string[];
    id: "sql";
    sourceGlobs: readonly string[];
}, {
    grammar?: GrammarAssetMetadata;
    bareCallsAmbiguous?: boolean;
    collector: "none";
    displayName: string;
    extensions: readonly string[];
    id: "lua";
    sourceGlobs: readonly string[];
}, {
    grammar?: GrammarAssetMetadata;
    bareCallsAmbiguous?: boolean;
    collector: "none";
    displayName: string;
    extensions: readonly string[];
    id: "elixir";
    sourceGlobs: readonly string[];
}, {
    grammar?: GrammarAssetMetadata;
    bareCallsAmbiguous?: boolean;
    collector: "none";
    displayName: string;
    extensions: readonly string[];
    id: "zig";
    sourceGlobs: readonly string[];
}, {
    grammar?: GrammarAssetMetadata;
    bareCallsAmbiguous?: boolean;
    collector: "none";
    displayName: string;
    extensions: readonly string[];
    id: "scala";
    sourceGlobs: readonly string[];
}, {
    grammar?: GrammarAssetMetadata;
    bareCallsAmbiguous?: boolean;
    collector: "none";
    displayName: string;
    extensions: readonly string[];
    id: "dart";
    sourceGlobs: readonly string[];
}, {
    grammar?: GrammarAssetMetadata;
    bareCallsAmbiguous?: boolean;
    collector: "none";
    displayName: string;
    extensions: readonly string[];
    id: "haskell";
    sourceGlobs: readonly string[];
}, {
    grammar?: GrammarAssetMetadata;
    bareCallsAmbiguous?: boolean;
    collector: "none";
    displayName: string;
    extensions: readonly string[];
    id: "ocaml";
    sourceGlobs: readonly string[];
}, {
    grammar?: GrammarAssetMetadata;
    bareCallsAmbiguous?: boolean;
    collector: "none";
    displayName: string;
    extensions: readonly string[];
    id: "perl";
    sourceGlobs: readonly string[];
}, {
    grammar?: GrammarAssetMetadata;
    bareCallsAmbiguous?: boolean;
    collector: "none";
    displayName: string;
    extensions: readonly string[];
    id: "r";
    sourceGlobs: readonly string[];
}];
export declare const getLanguage: (id: string) => LanguageEntry | undefined;
export declare const languageForPath: (filePath: string) => LanguageEntry | undefined;
export declare const allSourceExtensions: () => readonly string[];
export declare const treeSitterLanguageEntries: () => readonly LanguageEntry[];
export declare const knownLanguageIds: () => readonly string[];
