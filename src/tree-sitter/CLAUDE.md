# src/tree-sitter
Shared table-driven tree-sitter runtime, single-query collector, and engine provider normalisation.

## What lives here
- `types.ts`: `TreeSitterTableRow`, `TreeSitterLanguageRuntime`, `TreeSitterProviderOptions`, `TreeSitterFact`, and `TreeSitterFileFacts`.
- `wasm.ts`: `grammarWasmPath(languageId)` resolving vendored `.wasm` paths under `src/tree-sitter/grammars/`.
- `runtime.ts`: Singleton `Parser.init()`, `loadTreeSitterLanguage`, cached parser/query per language, and `ProviderUnavailable` error mapping.
- `collect.ts`: Single-query file collection with `tree.delete()` cleanup, `parse-error` handling, and 1-based UTF-16 span mapping.
- `normalise.ts`: Generic rule-based normalisation (lowest `patternIndex` dedupe, container/member qualification, `module`/`declaration`/`member`/`site` entities).
- `provider.ts`: `createTreeSitterProvider(row, options)` producing `EngineProvider` with SHA-256 `configKey`.
- `tables/`: Per-language self-contained query tables.

Python's table attaches a versioned scope resolver for captured-source import and call relations. Go receiver methods attach to a unique top-level type across files sharing both the repository-relative directory and declared package; package-root Go files use their declared package name as the qualified-name prefix. Go and Python record exportedness; Ruby does not. File queries for Go remain physical-file scoped while declaration traversal follows attached members.

## Must not import
- No `**/rules/**`, closed-source scope, `node:fs`, `node:child_process`, or `ts.sys` in production `.ts`; `.ts` files stay within 300 lines.
