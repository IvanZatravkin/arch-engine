# src/rules
Opt-in architecture rule builders over collected repository, hierarchy, and Rust facts.

## What lives here
- `index.ts`: Public barrel for opt-in rule builders.
- `file-lines.ts`: `DEFAULT_MAX_FILE_LINES` (250) and `fileLinesFindings` enforcing per-file line limits over `RepositoryFileFact`.
- `hierarchy.ts`: `hierarchyFindings` and `topLevelModule` enforcing runtime branch dependencies and public index entries.
- `rust.ts`: `runRustArchitecture` composes `fileLinesFindings`, `hierarchyFindings`, and SQL-location checks over a Rust crate via optional `web-tree-sitter`.
- `rules.test.ts`: Tests file-line, hierarchy, and Rust rule diagnostics and findings.

## Entry points
- Package export `./rules` (`package.json` -> `./dist/cjs/rules/index.js` / `./dist/esm/rules.mjs`): `DEFAULT_MAX_FILE_LINES`, `fileLinesFindings`, `hierarchyFindings`, `topLevelModule`, `runRustArchitecture`.

## Must not import
- No `**/rules/**` (in import specifiers), closed-source scope, `node:fs`, `node:child_process`, `ts.sys`, `eval`, or `Function` constructor in production `.ts`; `.ts` files stay within 300 lines.

## Commands
- `pnpm exec jest src/rules`
