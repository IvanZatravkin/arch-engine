# src/engine
Normalised multi-language store, typed/JSON evaluator, limits and caching. Cross-source queries join attached history or CPU evidence to source entities.

## What lives here
- `open.ts`, `provider.ts`, `typescript.ts`, `typescript-options.ts`, `rust-provider.ts`, `extensions.ts`: `openEngine`, `unavailable`, the `typescript` and `rust` provider specs, custom `engineExtension`.
- `normalise-source-tree.ts`, `normalise-rust.ts`, `normalise-rust-architecture.ts`: Normalise language catalogs into store entities and relations.
- `store.ts`, `schema.ts`, `cache.ts`: Indexed `Store`, `Entity`/`Relation`/`Limit` schema, fingerprint-keyed in-memory/disk `StoreCache`.
- `query.ts`, `steps.ts`, `evaluate.ts`, `limits.ts`, `capture-limits.ts`, `errors.ts`: `Query` builder, canonical JSON steps, step evaluator, provider/capture limit diagnostics, `QueryError`.
- `compat.ts`: `queryModel` adapts legacy `CodebaseModel` into an `Engine`.
- `*.test.ts`, `navigation.fixture.ts`: Unit and contract tests for providers, queries, caching, limits, and extensions.

## Entry points
- Package export `./engine` (`package.json` -> `./dist/cjs/engine/index.js` / `./dist/esm/engine.mjs`): `openEngine`, `Query`, `parseQuery`/`serialiseQuery`, `typescript`/`rust`/`go`/`python`/`wgsl`/`yaml` providers, `rustParserWasmPath`, `engineExtension`, `readLimits`, `queryModel`, cache helpers.
- Imported by `cli`, `compat`, `gate`, `snapshot`, and language providers (`go`, `python`, `querying`, `wgsl`, `yaml`).

## Must not import
- No `**/rules/**`, closed-source scope, `node:fs`, `node:child_process`, `ts.sys`, `eval`, or `Function` constructor in production `.ts`; `.ts` files stay within 300 lines.

## Commands
- `pnpm exec jest src/engine`
