# src/release
Release-gate test suites verifying source boundaries, package hygiene, and third-party notices.

## What lives here
- `ruling-contracts.test.ts`: Asserts no `fs`/`child_process`/`ts.sys`/`eval`/`Function` in `src/{querying,engine,rules}` production code; checks MIT license, `skills`, omitted `PROVENANCE.md`/`proof`, absence of private names/words across `dist`/`skills`/docs, and fail-closed unresolved-import queries.
- `third-party-notices.test.ts`: Tests `scripts/generate-third-party-notices.cjs` (`generate`, `writeNotices`) with mocked/offline pnpm lockfile/store graphs, license failure cases, and `wasm32-unknown-unknown` Cargo closure + WASM asset parity (`naga_bridge.wasm`).
- `rust-grammar-notices.test.ts`: Rejects a bundled Rust grammar (source or shipped copy) that does not match its pinned SHA-256.
- `tree-sitter-grammar-notices.test.ts`: Verifies vendored Python/Go/Ruby WASM SHA-256s and licences against `LANGUAGE_REGISTRY`, build script, and notice generator.

## Entry points
- No package export or runtime entry point; executed by Jest (`jest.config.cjs`).

## Must not import
- `*.test.ts` files here are exempt from `node:fs`/`node:child_process` restrictions, but still may not import `**/rules/**` or the closed-source scope; `.ts` files stay within 300 lines.

## Commands
- `pnpm exec jest src/release`
