# src/rust
Syntactic Rust source, module-tree, `use`-resolution, and Cargo workspace/dependency fact collectors over `web-tree-sitter` CSTs and captured `Cargo.toml` manifests.

## What lives here
- `index.ts`: `createRustSourceTreeQuery`, `createRustSyntaxQuery`, `collectRustParseLimits`, `rustSyntaxFactsKey`, and re-exports from `architecture/`, `facts.ts`, and `syntax.ts`.
- `syntax.ts`: `RustParser`/`RustSyntaxNode` adapter contracts, `parseRust`, `cachedRustParser`, attribute/comment/span helpers.
- `modules.ts`, `use-tree.ts`, `uses.ts`: Discovers crate `mod` trees (including `#[path]` and `#[cfg]`) and performs two-pass `use`/`pub use` resolution across modules and Cargo crates.
- `cargo.ts`, `cargo-lints.ts`: Reads Cargo workspace members, crate targets, dependencies, and `[workspace.lints]`/`[lints]` via `toml-eslint-parser`.
- `facts.ts`: Collects string literals (macro/test context) and `#[cfg(test)]` modules into `RustSyntaxFact`.
- `wasm.ts`, `tree-sitter-rust.wasm`: the bundled grammar.
- `architecture/`: Subfolder for Rust architecture declarations, signatures, members, metrics, and type-path facts.
- `rust.test.ts`, `hardening.test.ts`, `u6-cargo-uses.test.ts`, `raw-reference.test.ts`: Tests for `mod`/`use` resolution, Cargo manifests, parse limits, raw borrows.

## Entry points
- Package export `./rust` (`package.json` -> `./dist/cjs/rust/index.js` / `./dist/esm/rust.mjs`): `createRustSourceTreeQuery`, `createRustSyntaxQuery`, `collectRustParseLimits`, `rustSyntaxFactsKey`, `RUST_PARSER_ASSET`, `rustParserWasmPath`, and `architecture` exports.
- Imported by `src/engine/rust-provider.ts`, `src/engine/normalise-rust.ts`, `src/rules/rust.ts`, and `src/cli/input.ts`.

## Must not import
- No `**/rules/**`, closed-source scope, `node:fs`, `node:child_process`, or `ts.sys` in production `.ts`; `.ts` files stay within 300 lines. (Callers supply the `RustParser` instance.)

## Commands
- `pnpm exec jest src/rust`
