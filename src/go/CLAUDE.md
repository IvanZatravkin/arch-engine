# src/go
Collects Go declarations, methods, and struct fields from captured `.go` sources via `web-tree-sitter` and normalises them into engine entities and containment relations.

## What lives here
- `index.ts`: Defines `go`, `goFactsKey`, `GO_PARSER_ASSET` (`tree-sitter-go` 0.25.0), snapshot collection, and normalisation into `module`, `declaration`, and `member` entities with `contains` edges and `parse-error` limits.
- `syntax.ts`: Adapts an initialized `web-tree-sitter` `Parser` and `queries/tags.scm` (plus a struct `FIELD_QUERY`) into `GoParser` via `createGoParser`.
- `go.test.ts`: Unit tests for Go declaration, method receiver, struct field, and parse-error collection.

## Entry points
- Package export `./go` (`package.json` -> `./dist/cjs/go/index.js` / `./dist/esm/go.mjs`): `go`, `createGoParser`, `goFactsKey`, `GO_PARSER_ASSET`, and types `GoParser`, `GoOptions`, `GoFact`, `GoFileFacts`.
- `./engine` re-exports all of these except `createGoParser`.
- Called by `src/cli/input.ts` when snapshots contain `.go` files.

## Must not import
- No `**/rules/**`, closed-source scope, `node:fs`, `node:child_process`, or `ts.sys` in production `.ts`; `.ts` files stay within 300 lines. (Host callers supply the WASM parser and `tags.scm` text.)

## Commands
- `pnpm exec jest src/go`
