# src/rust/architecture
Collects syntactic Rust architecture facts—declarations, items/members, normalized function signatures, attributes, module metrics, and written type paths—for the `rust` provider.

## What lives here
- `index.ts`: Defines `rustArchitectureFactsKey` and `createRustArchitectureQuery`, re-exporting `collectRustArchitectureFacts` and fact types.
- `facts.ts`, `items.ts`: Walks Rust CSTs (`collectRustArchitectureFacts`, `collectItemDeclaration`) for structs, enums, unions, traits, impls, functions, const/static initializers, calls, `unsafe`, and limits.
- `attributes.ts`, `signatures.ts`, `module-metrics.ts`: Parses outer/inner attributes (`#[cfg(test)]`, lint attrs, doc comments), normalized `rustFunctionSignature` strings, and `computeModuleMetrics` (including opt-in raw physical lines).
- `type-paths.ts`, `support.ts`: Extracts `collectHostTypePaths`/`collectTypeParams`, visibility, spans, and shared fact types.
- `architecture.test.ts`, `signatures.test.ts`, `u6-*.test.ts`: Tests for signatures, items, metrics, type paths, variants, and consts.

## Entry points
- Re-exported by `src/rust/index.ts` (`./rust`): `createRustArchitectureQuery`, `collectRustArchitectureFacts`, `rustArchitectureFactsKey`, and architecture fact types.
- Consumed by `src/engine/rust-provider.ts` and `src/engine/normalise-rust-architecture.ts`.

## Must not import
- No `**/rules/**`, closed-source scope, `node:fs`, `node:child_process`, or `ts.sys` in production `.ts`; `.ts` files stay within 300 lines.

## Commands
- `pnpm exec jest src/rust/architecture`
