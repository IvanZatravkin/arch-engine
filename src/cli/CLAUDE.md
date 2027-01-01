# src/cli
Command-line host adapter for `arch-engine query`, `arch-engine owners`, and `arch-engine rules diagnose`.

## What lives here
- `main.ts`, `args.ts`: Subcommand dispatch (`query`, `owners`, `rules diagnose`), shared flag parsing (`parseFlags`, `nonNegative`, `UsageError`).
- `input.ts`, `input.test.ts`: Captures source and revision-bound evidence, resolves cache outside the repo, loads parsers from `LANGUAGE_REGISTRY`, opens `Engine`.
- `query.ts`: `runQuery` executes inline or `@file` JSON query steps (`--one`, `--explain`, `--expect`, `--inspect`, `--limit`).
- `owners.ts`: `runOwners` verifies `arch-owners.json` over engine facts, safely syncs/checks/cleans governed `ARCHLENS.md` files, emits ESLint snippets (`--eslint`), and runs non-blocking advisory checks (`--advisory`).
- `rules.ts`: `runDiagnose` loads a project `--rules` gate module, runs `runGate`, and prints JSON or formatted census.

## Entry points
- `arch-engine` bin (`package.json` -> `dist/cjs/cli/main.js` from `main.ts`).
- `runQuery` in `query.ts`, `runOwners` in `owners.ts`, and `runDiagnose` in `rules.ts`: called by `main.ts`.
- `openInput` in `input.ts`: called by `runQuery` and `runDiagnose`.

## Must not import
- No `**/rules/**` or closed-source scope; `.ts` files stay within 300 lines. (Host adapter exempt from `node:fs` and `node:child_process` restrictions.)

## Commands
- Run `pnpm exec jest src/cli`, `pnpm build && node --test test/package.test.mjs`, and `pnpm check`.
