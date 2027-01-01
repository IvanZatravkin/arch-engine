# src/querying/package-surface
Collects TypeScript package manifest entry points, exported declarations, and effective re-export resolution from a captured `package.json` and a scoped TypeScript 7 session.

## What lives here
- `index.ts`, `types.ts`: `createPackageSurfaceQuery`, `packageSurfaceFactsKey`, `packageSurfaceExtension`, manifest field parsing (`exports`, `main`, `module`, `browser`, `types`, `typesVersions`), and `PackageSurfaceFacts` types.
- `bindings.ts`, `export-resolution.ts`, `exports.ts`: Traverses local module re-exports (including star conflicts and cycles) and resolves authored exported symbols via the TypeScript checker.
- `normalise.ts`, `support-sources.ts`: Normalises package-surface facts into store entities/relations/limits (`normalisePackageSurface`) and collects manifest support files (`packageSupportSources`).
- `*.test.ts`: Tests for default exports, entry classification, export loss, star resolution, containment, and normalisation.

## Entry points
- Re-exported through `src/querying/index.ts` (`./querying`): `createPackageSurfaceQuery`, `packageSurfaceExtension`, `packageSurfaceFactsKey`, `PackageSurfaceConfig`, and `PackageSurfaceFacts` types.

## Must not import
- No `**/rules/**`, closed-source scope, `node:fs`, `node:child_process`, or `ts.sys` in production `.ts`; `.ts` files stay within 300 lines.

## Commands
- `pnpm exec jest src/querying/package-surface`
