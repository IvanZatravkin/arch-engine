# src
Unified code-query engine, language providers, snapshot capture, rule gate, and CLI.

## What lives here
- `snapshot`: Capture directories, Git revisions, or in-memory files into immutable `SnapshotFileSystem` inputs.
- `core`: Generic rule contract (`finding`, `ArchitectureRule`), legacy `runArchitecture`, glob matching, TOML loader.
- `querying` (`package-surface`, `style`): TypeScript `ts-morph` project loading, fact catalog, AST/symbol/value-flow/style queries.
- `languages`: Supported language registry and collector capabilities.
- `tree-sitter`: Shared grammar runtime, query tables, and Tree-sitter language collectors.
- `rust` (`architecture`), `wgsl` (`naga-bridge`, `naga-bridge/src`), `yaml`: Language-specific fact collectors and parsers.
- `engine`: Normalises provider outputs into one `Store`, evaluates `Query` JSON/builder pipelines, manages caching and limits.
- `gate`: Scoped-rule runner (`runGate`), baseline matching, graph coverage, and census formatting.
- `rules`, `reporting`: Opt-in architecture rules (`fileLinesFindings`, `hierarchyFindings`, `runRustArchitecture`) and finding formatter.
- `cli`, `compat`, `testing`, `release`: `arch-engine` CLI binary, collector-era `./compat` facade, test fixture/solver harness, release tests.

## Entry points
- Data flow: host input -> `snapshot` -> language collectors (`querying`, `tree-sitter`, `rust`, `wgsl`, `yaml`) -> `engine` (`Store` + `Query`) -> `gate` / `rules` / `reporting` -> `cli`.
- Package exports in `package.json`: `bin` `arch-engine` (`cli/main.ts`) and subpaths `./{compat,core,engine,gate,querying,reporting,rust,rules,snapshot,testing,wgsl}`.

## Must not import
- Every `.ts` file: no `**/rules/**`, no closed-source scope, max 300 lines.
- Production `.ts` outside `cli`, `snapshot`, `testing`: no `node:fs`, `node:child_process`, or `ts.sys`.

## Commands
- Run heavy checks: `pnpm exec jest src/<folder>` for a folder's `*.test.ts`, or `pnpm check` for full verification.
