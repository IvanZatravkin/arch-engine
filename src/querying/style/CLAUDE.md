# src/querying/style
Collects verdict-free CSS-in-JS style definition and property facts from TypeScript 7 syntax using consumer-supplied factory and JSX attribute selectors.

## What lives here
- `bindings.ts`: Batch and memoize style lookups in the live query session. Syntax-only JavaScript retains visible values without checker lookups.
- `values.ts`: `collectStyleDefinitions`, `stylePropertySignature`, `styleCapabilitySignature`, and style query/fact types (`StyleQueryConfig`, `StyleDefinitionFact`, `StylePropertyFact`).
- `value-walker.ts`, `branch-walker.ts`, `call-walker.ts`: Walk authored style expressions, conditional/function branches, helper calls, and finite recipe maps.
- `input-provenance.ts`, `property-metadata.ts`, `value-signature.ts`: Resolve styled-callback parameter origins flowing into CSS declarations, selector/literal metadata, and canonical value signatures.

## Entry points
- Imported by `src/querying/style-query.ts` and re-exported through `src/querying/index.ts` (`createStyleQuery`, `styleProvenanceExtension`, `styleCapabilitySignature`, `stylePropertySignature`).

## Must not import
- No `**/rules/**`, closed-source scope, `node:fs`, `node:child_process`, or `ts.sys` in production `.ts`; `.ts` files stay within 300 lines.

## Commands
- No `*.test.ts` in this folder; run `pnpm exec jest src/querying/style-provenance.test.ts` or `pnpm exec jest src/querying`.
