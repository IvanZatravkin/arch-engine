# src/snapshot
Immutable snapshot model, read-only `SnapshotFileSystem`, host capture adapters, and disk store cache.

## What lives here
- `snapshot.ts`: `Snapshot`, `UncapturedEntry`, `VIRTUAL_ROOT`, `createSnapshot`, `snapshotFromFiles`, `snapshotLimits`, SHA-256 fingerprinting.
- `capture.ts`: `defaultCapture`, `defaultExcluded` (binary assets), `excludedDirectory` (`.git`, `node_modules`), tiered `planCapture` byte budgeting.
- `filesystem.ts`: `SnapshotFileSystem` (`DependencyView`, `FactProvenance`) serving captured files and optional `node_modules` lookups.
- `directory.ts`, `git.ts`, `dependency-types.ts`: Host source capture and optional installed types. Git history and CPU-profile adapters pin evidence outside the compiler-visible files.
- `store-cache.ts`, `store-cache-codec.ts`: `diskStoreCache`, `assertCacheDirectoryOutsideRoots`, and compressed V8 serialization for persisting engine stores outside analysed repos (`<key>.v8.gz`).
- `index.ts`: Public barrel.
- `*.test.ts`: Tests for capture tiers, symlink safety, Git snapshots, inventory limits, and `SnapshotFileSystem`.

## Entry points
- Package export `./snapshot` (`package.json` -> `./dist/cjs/snapshot/index.js` / `./dist/esm/snapshot.mjs`).
- Imported by `cli`, `core`, `engine`, `gate`, `querying`, `testing`, and language providers.

## Must not import
- No `**/rules/**` or closed-source scope; `.ts` files stay within 300 lines. (`snapshot` owns `node:fs` and `node:child_process` host capture.)

## Commands
- `pnpm exec jest src/snapshot`
