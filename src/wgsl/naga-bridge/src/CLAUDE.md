# src/wgsl/naga-bridge/src
Rust source for the `naga_bridge.wasm` WGSL parser and IR contract extractor.

## What lives here
- `lib.rs`: C-ABI WASM exports, Naga WGSL parsing, function/call/IR JSON serialization, and Rust unit tests. Parse failures include the rendered source diagnostic and bare Naga `Display` message.
- `wesl_compile.rs` compiles captured modules through a virtual resolver and maps Naga diagnostic labels to authored tokens within the main module. Ambiguous labels fall back to their declaration. Imported declarations never supply offsets for the main file.
- `equivalence.rs`: versioned per-function structural forms with child-first references to reachable Naga functions, types, globals, constants, overrides, and initializer expressions; unsupported or cyclic forms fail closed.
- `contracts.rs`: `extract_contracts` and `stage_str`, extracting `@group`/`@binding` globals (`BindingFact`), user structs (`StructFact`), and shader entry-point I/O and accessed bindings (`EntryPointFact`), plus contract unit tests.

## Entry points
- WASM ABI exports in `lib.rs`: `allocate`, `release`, `parse_wgsl`, `compile_wesl`, `output_pointer`, `output_length`, `clear_output` (called by `nagaParser` in `src/wgsl/bridge.ts`).
- Internal Rust module call: `contracts::extract_contracts(&module)` and `contracts::stage_str` called by `parse()` in `lib.rs`.

## Must not import
- No WASI, `std::fs`, `std::net`, `std::process`, or external host imports; relies only on `std` (alloc/collections/sync/ptr) and the crates pinned in `../Cargo.toml`.

## Commands
- `cargo test --manifest-path src/wgsl/naga-bridge/Cargo.toml`
- `pnpm run build:naga-bridge`
