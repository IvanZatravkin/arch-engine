# src/tree-sitter/tables
Self-contained per-language query tables consumed by the shared tree-sitter collector.

## What lives here
- `index.ts`: `TREE_SITTER_TABLES` map (`go`, `python`, `ruby`) and `getTreeSitterTable(id)` lookup.
- `python.ts`, `go.ts`, `ruby.ts`: Self-contained per-language queries for definitions, members, imports, calls, and literals.
- `*.test.ts`: Per-language query compilation and extraction tests.

## Must not import
- No `**/rules/**`, closed-source scope, `node:fs`, `node:child_process`, or `ts.sys` in production `.ts`; `.ts` files stay within 300 lines.
