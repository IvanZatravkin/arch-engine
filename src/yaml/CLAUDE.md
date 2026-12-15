# src/yaml
Collects explicit YAML mapping keys and sequence-item paths from captured `.yaml`/`.yml` documents and normalises them into engine declarations and containment relations.

## What lives here
- `index.ts`: Defines `yaml`, `yamlFactsKey`, `YAML_PARSER_ASSET` (`yaml` 2.9.1), first-document AST traversal via `parseAllDocuments` (`merge: false`), explicit `not-collected` limits for aliases/merge keys/dotted keys/complex keys/multi-document tails, and normalisation into `module` and `declaration` (`yaml-key`, `yaml-item`) entities.
- `yaml.test.ts`: Unit tests for YAML path collection, dotted/merge/alias limits, and parse-error handling.

## Entry points
- Exported via `src/engine/index.ts` (`./engine`): `yaml`, `yamlFactsKey`, `YAML_PARSER_ASSET`, and types `YamlOptions`, `YamlPathFact`, `YamlFileFacts` (no separate `./yaml` subpath in `package.json`).
- Called by `src/cli/input.ts` when snapshots contain `.yaml`/`.yml` files.

## Must not import
- No `**/rules/**`, closed-source scope, `node:fs`, `node:child_process`, or `ts.sys` in production `.ts`; `.ts` files stay within 300 lines.

## Commands
- `pnpm exec jest src/yaml`
