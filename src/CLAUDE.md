# src
Unified code-query engine, language providers, snapshot capture, rule gate, and CLI.

## What lives here
- `snapshot`: Capture directories, Git revisions, or in-memory files into immutable `SnapshotFileSystem` inputs.
- `core`: Generic rule contract (`finding`, `ArchitectureRule`), legacy `runArchitecture`, glob matching, TOML loader.
- `querying` (`package-surface`, `style`): TypeScript 7 query sessions, fact catalog and AST/symbol/value-flow/style queries.
- `languages`, `tree-sitter`: Source-language registry, shared tree-sitter runtime/collector/normaliser, and Python/Go/Ruby tables.
- `rust` (`architecture`), `wgsl` (`naga-bridge`, `naga-bridge/src`), `yaml`: Language-specific fact collectors and parsers.
- `engine`: Normalises provider outputs into one `Store`, evaluates `Query` JSON/builder pipelines, manages caching and limits.
- `gate`: Scoped-rule runner (`runGate`), baseline matching, graph coverage, and census formatting.
- `rules`, `reporting`: Opt-in architecture rules (`fileLinesFindings`, `hierarchyFindings`, `runRustArchitecture`) and finding formatter.
- `cli`, `compat`, `testing`, `release`: `arch-engine` CLI binary, `./compat` facade, test fixture harness, release tests.

## Entry points
- Data flow: host input -> `snapshot` -> collectors (`querying`, `tree-sitter`, `rust`, `wgsl`, `yaml`) -> `engine` -> `gate` / `rules` / `reporting` -> `cli`.
- Package exports in `package.json`: `bin` `arch-engine` (`cli/main.ts`) and subpaths `./{compat,core,engine,gate,querying,reporting,rust,rules,snapshot,testing,wgsl}`.

## Must not import
- Every `.ts` file: no `**/rules/**`, no closed-source scope, max 300 lines.
- Production `.ts` outside `cli`, `snapshot`, `testing`: no `node:fs`, `node:child_process`, or `ts.sys`.

## Commands
- Run heavy checks: `pnpm exec jest src/<folder>` for a folder's `*.test.ts`, or `pnpm check` for full verification.
