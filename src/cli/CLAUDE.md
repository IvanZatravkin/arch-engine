# src/cli
Command-line host adapter for `arch-engine query` and `arch-engine rules diagnose`.

## What lives here
- `main.ts`, `args.ts`: Subcommand dispatch (`query`, `rules diagnose`), shared flag parsing (`parseFlags`, `nonNegative`, `UsageError`).
- `input.ts`: Captures source and optional revision-bound evidence, resolves optional store cache outside the repo, loads Tree-sitter/Naga parsers, opens `Engine`.
- `query.ts`: `runQuery` executes inline or `@file` JSON query steps (`--one`, `--explain`, `--expect`, `--inspect`, `--limit`).
- `rules.ts`: `runDiagnose` loads a project `--rules` gate module, runs `runGate`, and prints JSON or formatted census.

## Entry points
- `arch-engine` bin (`package.json` -> `dist/cjs/cli/main.js` from `main.ts`).
- `runQuery` in `query.ts` and `runDiagnose` in `rules.ts`: called by `main.ts`.
- `openInput` in `input.ts`: called by `runQuery` and `runDiagnose`.

## Must not import
- No `**/rules/**` or closed-source scope; `.ts` files stay within 300 lines. (Host adapter exempt from `node:fs` and `node:child_process` restrictions.)

## Commands
- No `*.test.ts` in this folder; verified via `pnpm build && node --test test/package.test.mjs` and `pnpm check`.
