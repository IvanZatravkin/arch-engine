# src/core
Generic finding/rule contracts, legacy `runArchitecture` runner, source-glob matching, and TOML parser loading.

## What lives here
- `index.ts`: Defines `FindingSource`, `ArchitectureFinding`, `ArchitectureRule`, `finding`, and re-exports runner and glob helpers.
- `runner.ts`: `collectArchitectureFacts` and `runArchitecture` capture/open a `SnapshotFileSystem`, load `ts-morph` when `sourceTreeQuery` is used, run queries/rules, and enforce `compat.strict`.
- `source-globs.ts`: `SOURCE_GLOB`, `isSourceFile`, `globRegex`, `isExcludedDirectory`, `filesForPattern`, `uncapturedForPatterns`.
- `toml.ts`: `loadTomlParser` loads optional `toml-eslint-parser` across CJS/ESM via `createRequire`.
- `runner.test.ts`, `strict-compat.test.ts`: Unit tests for fact collection, runner validation, and strict limit throwing.

## Entry points
- Package export `./core` (`package.json` -> `./dist/cjs/core/index.js` / `./dist/esm/core.mjs`): `finding`, `collectArchitectureFacts`, `runArchitecture`, `isSourceFile`, and types.
- Used internally across `engine`, `gate`, `querying`, `reporting`, `rules`, and language folders.

## Must not import
- No `**/rules/**`, closed-source scope, `node:fs`, `node:child_process`, or `ts.sys` in production `.ts`; `.ts` files stay within 300 lines.

## Commands
- `pnpm exec jest src/core`
