# src/wgsl/naga-bridge
Rust `cdylib` crate (`arch-engine-wgsl-naga-bridge`) compiled to `wasm32-unknown-unknown` to compile captured WESL and parse WGSL into Naga 30.0.2 IR JSON for `../naga_bridge.wasm`.

## What lives here
- `Cargo.toml`: Crate manifest (`publish = false`, `crate-type = ["cdylib"]`) pinning `naga = "=30.0.2"` (features `wgsl-in`, `serialize`), `serde`, `serde_json`, `unicode-ident = "=1.0.27"`, and `wesl` and `wgsl-parse` 0.6.0.
- `Cargo.lock`: Lockfile (version 4) fixing exact transitive Rust crate versions for `--locked` builds.
- `src/`: Rust bridge implementation.

## Entry points
- Built via `scripts/build-naga-bridge.mjs` (`cargo build --locked --manifest-path src/wgsl/naga-bridge/Cargo.toml --target wasm32-unknown-unknown --release`), copying the compiled `.wasm` to `src/wgsl/naga_bridge.wasm`.
- `src/cli/input.ts` reads `../naga_bridge.wasm` and passes the bytes to `createNagaOnlyWgslParser` (`src/wgsl/bridge.ts`).

## Must not import
- No host-imported WASM capabilities (WASI, filesystem, network, process APIs); `src/wgsl/bridge.ts` checks `WebAssembly.Module.imports(module).length === 0`.
- No dependency on TypeScript, Node, or any closed-source scope.

## Commands
- `cargo test --manifest-path src/wgsl/naga-bridge/Cargo.toml`
- `pnpm run build:naga-bridge`
