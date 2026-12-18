# src/rust
Collects syntactic Rust and Cargo facts from captured text with an injected parser.

## What lives here
- `index.ts`: parser helpers, source/syntax queries, `collectRustCrateTree`, and architecture exports.
- `crate-tree*.ts`: one value-only Cargo, module, and `use` graph over file text and inventory.
- `syntax.ts`, `modules.ts`, `use-tree.ts`, `uses.ts`: parser contract, file module loading, and fixpoint `use` resolution.
- `cargo.ts`, `cargo-manifest.ts`, `cargo-workspaces.ts`, `cargo-lints.ts`: manifest, target, workspace, dependency, and lint facts.
- `facts.ts`, `architecture/`: Rust syntax and architecture facts; `wasm.ts` owns the bundled grammar.
- Tests cover modules, Cargo, use resolution, parse limits, and architecture facts.

The engine's Rust provider resolves bare and qualified function/macro calls from the completed module and `use` graph; method and expression calls remain `dispatch`.

## Entry points
- Package subpath `./rust` exports the source queries, parser assets, crate tree, and architecture facts.
- Callers initialize and supply `RustParser`; collectors never read disk or execute target code.

## Must not import
- No `**/rules/**`, closed-source scope, `node:fs`, `node:child_process`, or `ts.sys` in production `.ts`.
- Keep every `.ts` file within 300 lines.

## Commands
- `pnpm exec jest src/rust`
