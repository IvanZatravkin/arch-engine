# src/wgsl
Collects WGSL/WESL facts from captured snapshots using WESL 0.6.0 and Naga 30.0.2.

## What lives here
- `provider.ts`, `index.ts`: `wgsl` provider and public WGSL contracts.
- `compose.ts`, `rust-const.ts`: captured WESL linking and data-only `compose` rules. `shaders` selects files; `preamble` and ordered `fallbackPreambles` accept captured file paths, `{ file, rustConst }`, or `{ text }`; `siblingFallback` opts into same-directory filename candidates. Only snapshot text is read. Missing captured inputs fail closed. Mapped facts use original UTF-8 byte offsets.
- `bridge.ts`, `ir-contracts.ts`, `naga-response.ts`, `naga-bridge/`: WASM adapters, validated Naga IR responses, and Rust bridge source. Parse failures carry rendered `error`, bare `message`, and authored `errorSpans`.
- `facts.ts`, `spans.ts`, `call-kinds.ts`, `ir-attrs.ts`, `wesl.ts`, `normalise.ts`: syntax facts, authored span mapping, call classification, WESL imports, and engine entities/limits. Naga helper equivalence is versioned as `naga-30.0.2-v1` and fails closed when unavailable.
- `naga_bridge.wasm`, `dependency.json`: built Naga WASM and provenance metadata.
- `*.test.ts`: provider, contract, WESL and composition tests.

## Entry points
- Package subpath `./wgsl` exports `wgsl`, parser constructors, `createWgslFactsQuery`, and composition types.
- `src/engine/index.ts` re-exports `wgsl`, `WgslProviderOptions`, `WgslComposeRule` and `WgslPreambleSource`.
- `src/cli/input.ts` loads `naga_bridge.wasm` and the optional syntax artifact.

## Must not import
- Production TypeScript does not import `node:fs`, `node:child_process`, `ts.sys`, `**/rules/**`, or closed-source scope. TypeScript files stay within 300 lines. WASM modules import no host capabilities.

## Commands
- `pnpm exec jest src/wgsl`
- Rebuild the Naga artifact after bridge changes: `pnpm run build:naga-bridge`.
