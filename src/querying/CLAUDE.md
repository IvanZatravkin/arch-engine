# src/querying
TypeScript query sessions and verdict-free facts over captured snapshots.

## What lives here
- `index.ts`, `model.ts`, `collections.ts`, `diagnostic.ts`: `FactKey`/`FactQuery`/`FactCatalog`, `collectFactCatalog`, `requireQuerySession`, `CodebaseModel`, read-only collections, WHAT/WHY/HOW `Diagnosis` helpers.
- `ts7-*.ts`, `ts7-evidence/` provide the synchronous TypeScript 7 host, session, module resolution and review evidence.
- `source-resolution.ts` resolves module literals in their owning session. `ts7-session-syntax.ts` supplies syntax for selected JavaScript outside the checker program.
- `source-tree*.ts`, `ts7-ordinary*.ts`, `ts7-session-tree.ts`, `ts7-symbols.ts`: `sourceTreeQuery`, AST declarations, compiler-resolved edges, exports, symbol identities and depth-one call string literals.
- `*-evidence.ts`, `*-observations.ts`, `symbol-relations.ts`: Span-rich module, declaration, symbol, signature, and AST fingerprint evidence.
- `jsx.ts`, `value-flow*.ts`, `require-binding.ts`, `style-query.ts`, `repository-*.ts`, `workspace-*.ts`: JSX, value-flow, CommonJS, style, repo-file, and workspace queries; subfolders `package-surface` and `style`.
- `*.test.ts`: Unit tests for source-tree edges, package-surface, style provenance, signatures, and workspace resolution.

## Entry points
- Package export `./querying` (`package.json` -> `./dist/cjs/querying/index.js` / `./dist/esm/querying.mjs`): `collectFactCatalog`, `defineFactKey`, `sourceTreeQuery`, `createCodebaseModel`, `requireQuerySession` and query builders.
- Imported across `core`, `engine`, `gate`, `rules`, `testing`, and language providers (`go`, `python`, `rust`, `wgsl`, `yaml`).

## Must not import
- No `**/rules/**`, closed-source scope, `node:fs`, `node:child_process`, or `ts.sys` in production `.ts`; `.ts` files stay within 300 lines.

## Commands
- `pnpm exec jest src/querying`
