# src/compat
Backward-compatibility package subpath re-exporting collector-era APIs.

## What lives here
- `index.ts`: Thin barrel re-exporting everything from `../engine/compat` (`queryModel`, `../core`, `../querying`, `../reporting`, `../rust`).

## Entry points
- Package export `./compat` (`package.json` -> `./dist/cjs/compat/index.js` / `./dist/esm/compat.mjs`).

## Must not import
- No `**/rules/**`, closed-source scope, `node:fs`, `node:child_process`, or `ts.sys`; `.ts` files stay within 300 lines.

## Commands
- No `*.test.ts` in this folder; `pnpm exec jest src/engine/compat.test.ts` tests `../engine/compat`, and `pnpm build && node --test test/package.test.mjs` tests `./compat`.
