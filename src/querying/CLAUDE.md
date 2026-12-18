# src/querying
TypeScript `ts-morph` project loading, fact catalog, and verdict-free AST, symbol, module, style, and package-surface queries over captured snapshots.

## What lives here
- `index.ts`, `model.ts`, `collections.ts`, `diagnostic.ts`: `FactKey`/`FactQuery`/`FactCatalog`, `collectFactCatalog`, `requireQueryProject`, `CodebaseModel`, read-only collections, WHAT/WHY/HOW `Diagnosis` helpers.
- `project.ts`, `project-options.ts`, `snapshot-host.ts`, `source-resolution.ts`: `loadQueryProject`, `registerQuerySources`, tsconfig loading over `SnapshotFileSystem`, path canonicalisation, and specifier resolution.
- `source-tree*.ts`, `source-module-ast.ts`, `declarations.ts`, `export-evidence.ts`, `relations.ts`, `symbols.ts`, `typescript-evidence.ts`, `call-literals.ts`: `sourceTreeQuery`, AST declarations, compiler-resolved edges, exports, symbol identities, and depth-one call string literals.
- `*-evidence.ts`, `*-observations.ts`, `symbol-relations.ts`: Span-rich module, declaration, symbol, signature, and AST fingerprint evidence.
- `jsx.ts`, `value-flow*.ts`, `require-binding.ts`, `style-query.ts`, `repository-*.ts`, `workspace-*.ts`: JSX, value-flow, CommonJS, style, repo-file, and workspace queries; subfolders `package-surface` and `style`.
- `*.test.ts`: Unit tests for source-tree edges, package-surface, style provenance, signatures, and workspace resolution.

## Entry points
- Package export `./querying` (`package.json` -> `./dist/cjs/querying/index.js` / `./dist/esm/querying.mjs`): `collectFactCatalog`, `defineFactKey`, `sourceTreeQuery`, `createCodebaseModel`, `loadQueryProject`, and query builders.
- Imported across `core`, `engine`, `gate`, `rules`, `testing`, and language providers (`go`, `python`, `rust`, `wgsl`, `yaml`).

## Must not import
- No `**/rules/**`, closed-source scope, `node:fs`, `node:child_process`, or `ts.sys` in production `.ts`; `.ts` files stay within 300 lines.

## Commands
- `pnpm exec jest src/querying`
