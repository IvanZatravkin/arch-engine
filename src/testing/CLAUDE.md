# src/testing
Test harness for building temporary typed snapshot fixtures and running permission-confined solver subprocesses.

## What lives here
- `index.ts`: `withArchitectureFixture` writes a temp directory with `tsconfig.json`, captures it via `captureDirectory` + `installedDependencyTypes()`, loads a `ts-morph` `Project`, and invokes the callback with `QueryContext`.
- `solver-process.ts`: `runSolverProcess` spawns `node --permission` restricted to reading `dist/cjs` and `node_modules`, exposing either an in-memory snapshot reader or `engine.fromJSON` to a solver.
- `index.test.ts`: Verifies `installedDependencyTypes` resolution in fixture snapshots.

## Entry points
- Package export `./testing` (`package.json` -> `./dist/cjs/testing/index.js` / `./dist/esm/testing.mjs`): `withArchitectureFixture`. It does not export `solver-process.ts`.

## Must not import
- No `**/rules/**` or closed-source scope; `.ts` files stay within 300 lines. (Exempt from `node:fs` and `node:child_process` restrictions.)

## Commands
- `pnpm exec jest src/testing`
