# src/gate
Scoped-rule gate runner, baseline matching, graph coverage accounting, and census reporting.

## What lives here
- `rule.ts`: `ScopedRule`, `LegacyRule`, `GateRule`, `QueryView`, and `isScoped` type guard.
- `run.ts`: `runGate` executes scoped and legacy rules over an `Engine`, matches baselines, checks scope bounds/incomplete limits/minPopulation, and builds `Census`.
- `baseline.ts`: `matchBaseline` matches findings by `(rule, path, what)` against accepted debt counts and identifies `stale` entries.
- `coverage.ts`: `measureCoverage` tallies covered/uncovered modules, declarations, import edges, and call edges by rule and folder.
- `census.ts`, `format.ts`: `Census`, `RuleRow`, `FLAGS`, `limitCensus`, and `formatCensus` table/failure formatter.
- `gate.test.ts`: Tests for scoped/legacy execution, baselines, fail-closed flags, coverage, and formatting.

## Entry points
- Package export `./gate` (`package.json` -> `./dist/cjs/gate/index.js` / `./dist/esm/gate.mjs`): `runGate`, `matchBaseline`, `formatCensus`, `limitCensus`, `isScoped`, `FLAGS`.
- Imported by `src/cli/rules.ts` (`runDiagnose`).

## Must not import
- No `**/rules/**`, closed-source scope, `node:fs`, `node:child_process`, or `ts.sys` in production `.ts`; `.ts` files stay within 300 lines.

## Commands
- `pnpm exec jest src/gate`
