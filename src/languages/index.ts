/** Purpose: Public entry point for the single source-language registry and grammar metadata. */
export {
  GO_GRAMMAR_ASSET, LANGUAGE_REGISTRY, PYTHON_GRAMMAR_ASSET, RUBY_GRAMMAR_ASSET, RUST_GRAMMAR_ASSET,
  allSourceExtensions, getLanguage, knownLanguageIds, languageForPath, treeSitterLanguageEntries,
} from "./registry";
export type { GrammarAssetMetadata, LanguageCollectorKind, LanguageEntry } from "./registry";
