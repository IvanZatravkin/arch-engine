# src/reporting
Formatter that groups and renders `ArchitectureFinding` records into human-readable text.

## What lives here
- `index.ts`: `formatFinding` and `formatFindings`, grouping findings by `(ruleId, why, how)` and formatting `WHAT`/`WHY`/`HOW` blocks with `file:line:column`.
- `index.test.ts`: Tests exact-tuple grouping and formatting of locations.

## Entry points
- Package export `./reporting` (`package.json` -> `./dist/cjs/reporting/index.js` / `./dist/esm/reporting.mjs`): `formatFinding`, `formatFindings`.
- Imported by `src/engine`, `src/rules`, and re-exported by `src/compat`.

## Must not import
- No `**/rules/**`, closed-source scope, `node:fs`, `node:child_process`, or `ts.sys` in production `.ts`; `.ts` files stay within 300 lines.

## Commands
- `pnpm exec jest src/reporting`
