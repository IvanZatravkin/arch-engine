# src/languages
Single source-language registry and grammar asset metadata used by engine providers, capture filters, and host adapters.

## What lives here
- `registry.ts`: `LANGUAGE_REGISTRY`, pinned `GrammarAssetMetadata` constants (`RUST_GRAMMAR_ASSET`, `PYTHON_GRAMMAR_ASSET`, `GO_GRAMMAR_ASSET`, `RUBY_GRAMMAR_ASSET`), and lookup helpers (`getLanguage`, `languageForPath`, `allSourceExtensions`, `treeSitterLanguageEntries`, `knownLanguageIds`).
- `index.ts`: Public barrel re-exporting registry constants, helpers, and types.

## Entry points
- Re-exported through `src/engine/index.ts` (`arch-engine/engine`).
- Consumed by `src/tree-sitter/` and `src/engine/{provider,store,capture-limits,limits}.ts`.

## Must not import
- No `**/rules/**`, closed-source scope, `node:fs`, `node:child_process`, or `ts.sys`; `.ts` files stay within 300 lines.
