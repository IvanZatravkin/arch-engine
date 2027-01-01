# src/release
Release-gate test suites verifying the bundled grammar notices.

## What lives here
- `rust-grammar-notices.test.ts`: Rejects a bundled Rust grammar (source or shipped copy) that does not match its pinned SHA-256.
- `tree-sitter-grammar-notices.test.ts`: Verifies vendored Python/Go/Ruby WASM SHA-256s and licences against `LANGUAGE_REGISTRY`, build script, and notice generator.

## Entry points
- No package export or runtime entry point; executed by Jest (`jest.config.cjs`).

## Must not import
- `*.test.ts` files here are exempt from `node:fs`/`node:child_process` restrictions, but still may not import `**/rules/**` or the closed-source scope; `.ts` files stay within 300 lines.

## Commands
- `pnpm exec jest src/release`
