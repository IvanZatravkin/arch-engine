# src/testing
Test harness for building temporary typed snapshot fixtures and running permission-confined solver subprocesses.

## What lives here
- `index.ts`: `withArchitectureFixture` captures a temporary directory via `captureDirectory` + `installedDependencyTypes()` and opens one TypeScript session for a synchronous callback. Pass `compilerOptions` and `supportPaths` before collection.
- `fixture-directory.ts`: Creates temporary test files and removes the directory after use, including asynchronous CLI tests.
- `solver-process.ts`: `runSolverProcess` spawns `node --permission` restricted to reading `dist/cjs` and `node_modules`, exposing either an in-memory snapshot reader or `engine.fromJSON` to a solver.
- `index.test.ts`: Verifies `installedDependencyTypes` resolution in fixture snapshots.

## Entry points
- Package export `./testing` (`package.json` -> `./dist/cjs/testing/index.js` / `./dist/esm/testing.mjs`): `withArchitectureFixture`. It does not export `solver-process.ts`.

## Must not import
- No `**/rules/**` or closed-source scope; `.ts` files stay within 300 lines. (Exempt from `node:fs` and `node:child_process` restrictions.)

## Commands
- `pnpm exec jest src/testing`
