# src/python
Collects Python declarations, methods, and class fields from captured `.py` sources via `web-tree-sitter` and normalises them into engine entities and containment relations.

## What lives here
- `index.ts`: Defines `python`, `pythonFactsKey`, `PYTHON_PARSER_ASSET` (`tree-sitter-python` 0.25.0), snapshot collection, and normalisation into `module`, `declaration`, and `member` entities with `contains` edges and `parse-error` limits.
- `syntax.ts`: Adapts an initialized `web-tree-sitter` `Parser` and `queries/tags.scm` (plus a class-field assignment `FIELD_QUERY`) into `PythonParser` via `createPythonParser`.
- `python.test.ts`: Unit tests for Python classes, methods, functions, fields, and parse-error limits.

## Entry points
- Package export `./python` (`package.json` -> `./dist/cjs/python/index.js` / `./dist/esm/python.mjs`): `python`, `createPythonParser`, `pythonFactsKey`, `PYTHON_PARSER_ASSET`, and types `PythonParser`, `PythonOptions`, `PythonFact`, `PythonFileFacts`.
- `./engine` re-exports all of these except `createPythonParser`.
- Called by `src/cli/input.ts` when snapshots contain `.py` files.

## Must not import
- No `**/rules/**`, closed-source scope, `node:fs`, `node:child_process`, or `ts.sys` in production `.ts`; `.ts` files stay within 300 lines. (Host callers supply the WASM parser and `tags.scm` text.)

## Commands
- `pnpm exec jest src/python`
