# arch-engine

**A query builder for navigating code. Start from what you know and narrow a code search step by step until the answer is a list of exact places.**

It is built for coding agents and architecture checks. A query is a JSON list of steps over a snapshot of a directory or Git revision. The engine never runs your code, and when it cannot see something it says so instead of returning a confident zero.

## Install

arch-engine is not published to npm. You need Node 22.20 or newer and pnpm 11.20. Clone it, pack it, and install the archive in your project (`../your-project` below):

```sh
git clone https://github.com/IvanZatravkin/arch-engine arch-engine && cd arch-engine
pnpm install --frozen-lockfile
pnpm pack
cd ../your-project
npm install ../arch-engine/arch-engine-0.2.6.tgz
```

## Three questions

To run the examples, go back to the checkout from [Install](#install) (`cd ../arch-engine`).

The built CLI is checked in under `dist/`. In a project that installs the package, the same command is `arch-engine`.

### Who calls `saveDraft`, under any name?

Take all source files, then keep the calls that resolve to that one function:

```sh
node dist/cjs/cli/main.js query --dir examples/04-ts-barrel-alias-callers/fixtures \
  '{"v":1,"steps":[["files","src/**"],["sites",{"kind":"call","target":{"name":"saveDraft","file":"src/core/legacy-store.ts"}}]]}'
```

The answer, trimmed to the places and the count after each step:

```json
{
  "items": [
    { "text": "writeDraft",   "location": { "file": "src/app/direct.ts",     "line": 4 } },
    { "text": "persistDraft", "location": { "file": "src/app/via-barrel.ts", "line": 6 } }
  ],
  "trace": [
    { "step": 1, "label": "files(\"src/**\")", "count": 5 },
    { "step": 2, "label": "sites(…saveDraft…)", "count": 2 }
  ]
}
```

Neither call is spelled `saveDraft`: one goes through an import alias, the other through a renamed re-export. A local function that is also called `saveDraft`, a comment and a string are correctly left out. The full answer also carries a `dependency-types-off` limit: calls into installed packages are not resolved unless you ask for their types.

### Which Rust files use the `bus` crate?

Take the crate's files, then follow `use` edges backwards, across crates:

```sh
node dist/cjs/cli/main.js query --dir examples/05-query-gallery/fixtures \
  '{"v":1,"steps":[["files","crates/bus/src/**"],["importedBy"]]}'
```

```json
{
  "items": [
    { "name": "lib.rs", "location": { "file": "crates/render/src/lib.rs", "line": 1 } }
  ],
  "limits": []
}
```

Rust uses the bundled `tree-sitter-rust` grammar and `web-tree-sitter`, and crate names also need the optional `toml-eslint-parser` package. A checkout installs both.

### Which added files have the most churn, and which functions are hot?

Run both queries on the bundled Git history and CPU profile fixture from the checkout:

```sh
node examples/06-cross-source/run.mjs
```

To use your own data, replace `./project` with the repository path and `BASE` with a first-parent ancestor of its `HEAD`. This query ranks added files that still exist at `HEAD`:

```sh
node dist/cjs/cli/main.js query --repo ./project --history-base BASE --rev HEAD \
  '{"v":1,"steps":[["extensions",{"kind":"git-history-by-file"}],["join","head-file"],["orderBy",{"attr":"churn","direction":"desc"}],["limit",10]]}'
```

The joined rows keep the HEAD module facts beside each file's churn. Git capture runs in the host adapter; providers read only its captured records. Binary or missing line counts remain unknown and produce a limit.

The ranked file rows include the joined module identity:

```text
rank  path            name        churn
1     src/hot.ts      hot.ts      3
2     src/calm.ts     calm.ts     1
3     src/reused.txt  reused.txt  1
```

Point `--profile` at a CPU profile recorded at that revision to rank sampled CPU time and show static callers:

```sh
node dist/cjs/cli/main.js query --repo ./project --rev HEAD --profile ./capture/node.cpuprofile --inspect \
  '{"v":1,"steps":[["extensions",{"kind":"cpu-profile-by-function"}],["join","declaration"],["orderBy",{"attr":"selfUs","direction":"desc"}],["limit",10],["sources",{"kind":"calls"}]]}'
```

The profile is user-supplied evidence; the engine never runs the project or a profiler. A bare profile requires `--rev`, which asserts its source revision. Absolute Node file URLs are matched under `--repo` by default. For a profile recorded elsewhere, pass `--source-root` with the original source directory. A capture-kit runtime manifest can supply the revision and source root. Its revision must match the captured source revision. CPU attribution covers collected named TypeScript/JavaScript functions. Profiles for Rust, WASM, or other unsupported code report `not-collected`, not an empty result. `--inspect` retains the ranked declarations, including hot functions with no callers, alongside caller sites. The [query skill](skills/arch-engine-query/SKILL.md) describes both recipes and evidence acquisition.

The inspection shows the selected declarations with their sampled times:

```text
rank  path            name         selfUs  totalUs
1     src/hot.ts      drawFrame    40      40
2     src/calm.ts     idleFrame    10      10
3     src/hot.ts      renderFrame  0       40
```

For example, the caller list can include a compiler-resolved static call site:

```text
src/hot.ts:3  calls drawFrame
```

## What you can ask

Chain steps from any of these families. Each links into the [query reference](docs/reference.md#queries).

| To | Steps | Example question |
| --- | --- | --- |
| [Pick a starting set](docs/reference.md#queries) | `files`, `packages`, `repositoryFiles`, `extensions` | Which files make up the `render` crate? |
| [Narrow to code](docs/reference.md#queries) | `declarations`, `members`, `sites` | Where are the `unsafe` blocks? Which tests are ignored? |
| [Follow imports](docs/reference.md#queries) | `imports`, `importedBy`, `reachable` | What does the entry point load at run time? |
| [Follow symbols](docs/reference.md#queries) | `targets`, `sources`, `heritage`, `container` | Which function holds each caller? What does this class implement? |
| [Follow crates](docs/reference.md#queries) | `dependencies` | What does this crate depend on? |
| [Filter](docs/reference.md#queries) | `where`, `provider` | Which declarations are under the module path `crate::gpu`? |

A runnable query per question, with its expected answer, is in the [query gallery](examples/05-query-gallery/queries.json) and the [agent skill](skills/arch-engine-query/SKILL.md).

## Answers that fail closed

When a step finds nothing, `--explain` shows where matches exist outside the narrowing, so there is no reason to fall back to grep:

```sh
node dist/cjs/cli/main.js query --dir examples/05-query-gallery/fixtures --explain \
  '{"v":1,"steps":[["files","src/ui/**"],["declarations",{"kind":"class"}]]}'
```

```json
{
  "count": 0,
  "trace": [
    { "step": 1, "label": "files(\"src/ui/**\")", "count": 1 },
    { "step": 2, "label": "declarations({\"kind\":\"class\"})", "count": 0,
      "relaxed": { "count": 1, "places": ["src/shapes.ts:5"], "selected": "1 module" } }
  ]
}
```

`--expect N` fails when a gap could hide a match. This folder has one import that does not resolve, so "no imports" cannot be confirmed (exit code `1`):

```sh
node dist/cjs/cli/main.js query --dir examples/01-worker-reachability/fixtures/unresolved-import --expect 0 \
  '{"v":1,"steps":[["files","src/shared/**"],["imports"]]}'
```

```json
{
  "count": 0,
  "expected": 0,
  "ok": false,
  "limits": [{ "kind": "unresolved-import", "detail": "import './missing-dom' did not resolve" }]
}
```

Rust resolves bare and qualified function and macro calls through captured crate, module, and `use` paths. This query asks about a method call, which remains unresolved with reason `dispatch`, so it returns no resolved target. Target filters match resolved relations only; zero resolved targets does not rule out unresolved calls. `rustc` and `clippy` remain the authority on semantic resolution:

```sh
node dist/cjs/cli/main.js query --dir examples/02-rust-hot-loop/fixtures/hot-loop --expect 0 \
  '{"v":1,"steps":[["files","src/**"],["sites",{"kind":"call","text":"device.create_pipeline"}],["targets",{"kind":"calls"}]]}'
```

## Seven languages

| Language | What it collects | Needs |
| --- | --- | --- |
| TypeScript / JavaScript | Modules, imports, declarations, calls and type references, resolved by the TypeScript compiler | a `tsconfig.json` |
| Rust | Modules, `use` edges, Cargo crates and workspace dependencies, syntactic call sites and resolved bare/qualified function and macro calls, `unsafe`, lint attrs and `#[ignore]` tests | bundled `tree-sitter-rust` grammar and `web-tree-sitter`; optional `toml-eslint-parser` |
| WGSL | Shader declarations, Naga 30 IR, and opt-in captured-fragment composition | bundled Naga bridge (nothing extra) |
| Python | Declarations, classes, methods, fields, syntactic import/call/literal sites, and scope-resolved import/call relations | bundled `tree-sitter-python` grammar and `web-tree-sitter` |
| Go | Declarations and which are exported, methods, struct fields, and syntactic import/call/literal sites | bundled `tree-sitter-go` grammar and `web-tree-sitter` |
| Ruby | Modules, classes, methods, constants, and syntactic import/call/literal sites | bundled `tree-sitter-ruby` grammar and `web-tree-sitter` |
| YAML | Keys and list items with their paths and locations | nothing extra |

Missing optional parsers or languages without installed grammars surface as `not-collected` limits in the answer, never as empty zeros.

## Rules that show what they cover

An import lint rule passes silently when its glob matches no files. A rule here declares what it expects to select, and `rules diagnose` reports what it did select. [This gate](examples/05-query-gallery/gate.cjs) says UI code never reaches the storage module:

```sh
node dist/cjs/cli/main.js rules diagnose --rules examples/05-query-gallery/gate.cjs \
  --dir examples/05-query-gallery/fixtures --tsconfig tsconfig.json
```

The start of the report:

```text
Rules: 1 (1 gating, 0 unregistered)
RULE                    GATE    FUNNEL  TARGET  NEW  ACCEPTED  STALE  FLAG
ui-never-reaches-store  gating  1       1       0    0         0      ok

RULE                    ANCHOR  STATE     MATCHES  LOCATION
ui-never-reaches-store  write   resolved  1        src/store/db.ts:1
```

The gate fails if the scope matches no files, if the target disappears, or if the required anchor (`writeRecord`) is renamed. The [rule guide](docs/reference.md#rule-diagnostics) covers baselines, flags and graph coverage. More runnable rules: [worker reachability](examples/01-worker-reachability/run.mjs), [Rust hot loops](examples/02-rust-hot-loop/run.mjs), [WGSL helpers](examples/03-wgsl-naga-helpers/run.mjs) and [callers across barrels](examples/04-ts-barrel-alias-callers/run.mjs).

`arch-engine owners` checks the shared helpers you list in `arch-owners.json` and writes them into `ARCHLENS.md` files beside the code; with `--check` it reports drift without writing.

## Use it in code

The same queries run from TypeScript. Rules are plain functions over the results. [Typed extensions](docs/reference.md#typescript-query-extensions) use the version 2 querying contract and a scoped TypeScript 7 session.

**Breaking change for extension authors.** The engine now owns the compiler for all TypeScript queries. The project adapters have been removed. Follow the [migration example](docs/reference.md#migrate-a-project-based-extension) to resolve imports and print nodes in the owning session.

```ts
import { openEngine, typescript } from "arch-engine/engine";
import { captureDirectory } from "arch-engine/snapshot";

const snapshot = captureDirectory(process.cwd(), "my-project");
const engine = openEngine(snapshot, { providers: [typescript({ tsconfig: "tsconfig.json" })] });
const callers = engine.query()
  .files("src/**")
  .sites({ kind: "call", target: { name: "beginRenderPass" } })
  .all();
```

## What it does not do

- **It does not run your code.** Everything is static. Dynamic imports with computed paths, uncaptured files, and missing parsers appear as `limits`.
- **Rust call resolution is static and partial.** Bare and qualified function and macro calls resolve through captured crate, module, and `use` paths; method and expression calls can remain unresolved with reason `dispatch`.
- **Python resolves scope-aware imports and calls.** Go and Ruby collect syntactic sites only, so their import and call target relations report `not-collected`.
- **It ships no default rules.** Rules, thresholds, and accepted exceptions belong to your project.

## Status and licence

Early release, before 1.0. Expect the API to change. Queries carry a format version (`"v":1`). You can also pin an exact commit containing the checked-in `dist/`.

MIT licensed. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Every entrypoint, query step, option and limit is in the [reference](docs/reference.md).
