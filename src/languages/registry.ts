/** Purpose: Single canonical registry of source languages, extensions, collectors, and grammar assets. */
import path from "node:path";

import { RUST_PARSER_ASSET, RUST_PARSER_GRAMMAR } from "../rust/wasm";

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

export const RUST_GRAMMAR_ASSET: GrammarAssetMetadata = {
  abiVersion: RUST_PARSER_GRAMMAR.abiVersion,
  copyright: RUST_PARSER_GRAMMAR.copyright,
  id: RUST_PARSER_ASSET.package,
  language: "rust",
  licence: RUST_PARSER_ASSET.license,
  packageName: RUST_PARSER_ASSET.package,
  sha256: RUST_PARSER_GRAMMAR.sha256,
  upstreamTag: RUST_PARSER_ASSET.tag,
  version: RUST_PARSER_ASSET.version,
  wasmFile: RUST_PARSER_ASSET.file,
};

export const PYTHON_GRAMMAR_ASSET: GrammarAssetMetadata = {
  abiVersion: 15, copyright: "Copyright (c) 2016 Max Brunsfeld", id: "tree-sitter-python",
  language: "python", licence: "MIT", packageName: "tree-sitter-python",
  sha256: "16108b50df4ee9a30168794252ab55e7c93bfc5765d7fa0aa3e335752c515f47",
  upstreamTag: "v0.25.0", version: "0.25.0", wasmFile: "tree-sitter-python.wasm",
};

export const GO_GRAMMAR_ASSET: GrammarAssetMetadata = {
  abiVersion: 15, copyright: "Copyright (c) 2014 Max Brunsfeld", id: "tree-sitter-go",
  language: "go", licence: "MIT", packageName: "tree-sitter-go",
  sha256: "9504573f352b20be7f2f1911754d710622aedc15afff16d5ed8fb5645681aee7",
  upstreamTag: "v0.25.0", version: "0.25.0", wasmFile: "tree-sitter-go.wasm",
};

export const RUBY_GRAMMAR_ASSET: GrammarAssetMetadata = {
  abiVersion: 14, copyright: "Copyright (c) 2016 Rob Rix", id: "tree-sitter-ruby",
  language: "ruby", licence: "MIT", packageName: "tree-sitter-ruby",
  sha256: "09a96427d7c72f0613ed470cd9812223fc4a91d6a9c025c0235cc6bd59ff96f4",
  upstreamTag: "v0.23.1", version: "0.23.1", wasmFile: "tree-sitter-ruby.wasm",
};

const globsFor = (extensions: readonly string[]): readonly string[] => {
  const bare = extensions.map((ext) => ext.slice(1));
  return bare.length === 1 ? [`**/*.${bare[0]}`] : [`**/*.{${bare.join(",")}}`];
};

const entry = <const Id extends string, const Collector extends LanguageCollectorKind>(
  id: Id,
  displayName: string,
  extensions: readonly string[],
  collector: Collector,
  extra?: { readonly grammar?: GrammarAssetMetadata; readonly bareCallsAmbiguous?: boolean },
) => ({
  collector, displayName, extensions, id, sourceGlobs: globsFor(extensions), ...extra,
});

export const LANGUAGE_REGISTRY = [
  entry("typescript", "TypeScript", [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"], "typescript"),
  entry("rust", "Rust", [".rs"], "rust", { grammar: RUST_GRAMMAR_ASSET }),
  entry("wgsl", "WGSL", [".wgsl", ".wesl"], "wgsl"),
  entry("yaml", "YAML", [".yaml", ".yml"], "yaml"),
  entry("python", "Python", [".py"], "tree-sitter", { grammar: PYTHON_GRAMMAR_ASSET }),
  entry("go", "Go", [".go"], "tree-sitter", { grammar: GO_GRAMMAR_ASSET }),
  entry("ruby", "Ruby", [".rb"], "tree-sitter", { bareCallsAmbiguous: true, grammar: RUBY_GRAMMAR_ASSET }),
  entry("c", "C", [".c", ".h"], "none"),
  entry("cpp", "C++", [".cc", ".cpp", ".cxx", ".hh", ".hpp", ".hxx"], "none"),
  entry("csharp", "C#", [".cs"], "none"),
  entry("java", "Java", [".java"], "none"),
  entry("kotlin", "Kotlin", [".kt", ".kts"], "none"),
  entry("swift", "Swift", [".swift"], "none"),
  entry("php", "PHP", [".php"], "none"),
  entry("shell", "Shell", [".sh", ".bash", ".zsh"], "none"),
  entry("sql", "SQL", [".sql"], "none"),
  entry("lua", "Lua", [".lua"], "none"),
  entry("elixir", "Elixir", [".ex", ".exs"], "none"),
  entry("zig", "Zig", [".zig"], "none"),
  entry("scala", "Scala", [".scala"], "none"),
  entry("dart", "Dart", [".dart"], "none"),
  entry("haskell", "Haskell", [".hs"], "none"),
  entry("ocaml", "OCaml", [".ml", ".mli"], "none"),
  entry("perl", "Perl", [".pl", ".pm"], "none"),
  entry("r", "R", [".r"], "none"),
] as const satisfies readonly LanguageEntry[];

const byId = new Map<string, LanguageEntry>(LANGUAGE_REGISTRY.map((item) => [item.id, item]));
const byExtension = new Map<string, LanguageEntry>(LANGUAGE_REGISTRY.flatMap((item) => item.extensions.map((ext) => [ext, item] as const)));
const SOURCE_EXTENSIONS: readonly string[] = LANGUAGE_REGISTRY.flatMap((item) => item.extensions.map((ext) => ext.slice(1)));
const TREE_SITTER_ENTRIES: readonly LanguageEntry[] = LANGUAGE_REGISTRY.filter((item) => item.collector === "tree-sitter");
const LANGUAGE_IDS: readonly string[] = LANGUAGE_REGISTRY.map((item) => item.id);

export const getLanguage = (id: string): LanguageEntry | undefined => byId.get(id);

export const languageForPath = (filePath: string): LanguageEntry | undefined => {
  const ext = path.posix.extname(filePath);
  if (!ext) return undefined;
  const exact = byExtension.get(ext);
  if (exact !== undefined) return exact;
  const folded = byExtension.get(ext.toLowerCase());
  return folded !== undefined && folded.collector !== "typescript" ? folded : undefined;
};

export const allSourceExtensions = (): readonly string[] => SOURCE_EXTENSIONS;
export const treeSitterLanguageEntries = (): readonly LanguageEntry[] => TREE_SITTER_ENTRIES;
export const knownLanguageIds = (): readonly string[] => LANGUAGE_IDS;
