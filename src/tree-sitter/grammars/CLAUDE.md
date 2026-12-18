# src/tree-sitter/grammars

Vendored MIT-licensed tree-sitter WebAssembly grammar binaries and upstream licence texts, resolved by `grammarWasmPath(languageId)` in `../wasm.ts`.

## Vendored assets
- `tree-sitter-go.wasm` + `LICENSE.go.txt` (`tree-sitter-go` v0.25.0, MIT, ABI 15)
- `tree-sitter-python.wasm` + `LICENSE.python.txt` (`tree-sitter-python` v0.25.0, MIT, ABI 15)
- `tree-sitter-ruby.wasm` + `LICENSE.ruby.txt` (`tree-sitter-ruby` v0.23.1, MIT, ABI 14)

## Rules
- Every `.wasm` binary here must carry a matching `LICENSE.<language>.txt` and match the `sha256` and `abiVersion` recorded in `src/languages/registry.ts`.
