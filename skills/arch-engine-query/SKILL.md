---
name: arch-engine-query
description: Navigate TypeScript/JavaScript (TS/JS), Rust, WGSL (as Naga IR), Python, Go, Ruby, and YAML codebases with compiler- and parser-backed `arch-engine query` step chains instead of grep or reading files as text.
---

# Querying code with `arch-engine`

Use `arch-engine query` to locate declarations, aliased calls, imports, crate edges, and string literals over a captured snapshot. Never grep or read source files as strings to locate symbols or call sites — comments, string literals, multi-line signatures, and same-named siblings break text scans.

```sh
arch-engine query [--rev REV [--repo DIR] [--history-base BASE] [--profile FILE [--source-root DIR] | --runtime-manifest FILE] | --dir DIR] [--tsconfig FILE] [--cache-dir DIR] [--one | --explain | --expect N | --inspect] [--limit N] '<steps JSON>' | @steps.json
```

- `--one`: expect exactly one match (`0` exit with the entity, `1` exit on `none`, `several`, or `not-collected`).
- `--explain`: print per-step counts, relaxed counts, and limits without failing on zero or multiple matches.
- `--expect N`: check that the count equals `N` with no `not-collected`, `uncaptured`, or `unresolved-call` limits.
- `--cache-dir DIR`: reuse a disk store cache outside the repository so repeated queries run in milliseconds.
- Exit codes: `0` answer found, `1` query ran and returned `none` / `several` / `not-collected` / failed `--expect`, `2` invalid steps or bad input.

For ArchLens change reports, use stored query anchors instead of text matching — see the "Query anchors" section of ArchLens's `skills/archlens-report/SKILL.md`.

## Join captured evidence

The CLI captures Git history at pinned base and head revisions. Profiles are supplied as a V8 `.cpuprofile` or a capture-kit runtime manifest; the engine reads the profile and referenced source maps as data and never launches the target or a profiler. A bare profile needs `--rev REV`, an explicit assertion about the profile's source. A manifest can provide its revision; when `--rev` is also supplied, the revisions must match. History endpoints are resolved and pinned during capture. A subdirectory `--repo` returns paths relative to that directory and follows renames across its boundary.

Recently added HEAD files ranked by first-parent churn:

```sh
arch-engine query --repo . --history-base BASE --rev HEAD \
  '{"v":1,"steps":[["extensions",{"kind":"git-history-by-file"}],["join","head-file"],["orderBy",{"attr":"churn","direction":"desc"}],["limit",10]]}'
```

The result joins churn to each file's HEAD module facts. Missing or binary line counts stay unknown and appear as limits.

Sampled hot functions and their statically resolved callers:

```sh
arch-engine query --repo . --rev HEAD --profile ./capture/node.cpuprofile --inspect \
  '{"v":1,"steps":[["extensions",{"kind":"cpu-profile-by-function"}],["join","declaration"],["orderBy",{"attr":"selfUs","direction":"desc"}],["limit",10],["sources",{"kind":"calls"}]]}'
```

For a bare profile, use `--source-root DIR` when the recorded source directory differs from `--repo`. For a capture-kit manifest, use the `sourceRoot` recorded in the manifest.

Use `totalUs` instead of `selfUs` to rank inclusive time. `--inspect` preserves the ranked declarations, including functions with no callers. Attribution supports collected TypeScript/JavaScript callable declarations; Rust, WASM and other unsupported code report `not-collected` rather than no matches.

The package also exports `captureGitHistory`, `captureCpuProfile` and `withCapturedEvidence` from `arch-engine/snapshot`. For absolute Node URLs from a bare profile, pass the recorded directory as `captureCpuProfile`’s `sourceRoot`. Attach the inert captures to `captureGit`'s source snapshot, then pass the same JSON steps to `openEngine(...).fromJSON(...)`. See the [cross-source example](../../examples/06-cross-source/).

## Four habits

### 1. Start from the narrowest handle you know

Open the query with the most specific scope you already hold, then narrow inside it:

- `["files", "src/audio/**"]`, `["files", ["src/a.ts", "src/b.ts"]]`, or `["files", { "glob": "crates/render/src/**", "kind": "production", "crate": "render" }]`
- `["declarations", { "kind": "function", "name": "encodeSpectrum", "exported": true }]`
- `["repositoryFiles", "**/*.toml"]` for non-code files (must be step 1)

`files(...)` filters the collected universe without shrinking collection, so reverse steps (`importedBy`, `sources`) still see callers outside that filter. Keep in mind:
- `export const f = () => ...` is collected with `kind: "variable"`, not `"function"`, and nested arrow functions are queried through their enclosing declaration or `sites(...)`.
- Higher-order components written as `export const Comp = wrap(function Comp() {})` emit both an outer `kind: "variable", exported: true` and an inner `kind: "function", exported: false`; pass `exported: true` or `kind: "variable"` to disambiguate `--one`.
- Class, interface, and enum members live under `members(...)`, not `declarations(...)` (e.g. `[["files", "src/a.ts"], ["declarations", { "name": "Registry" }], ["members", { "name": "create" }]]`).
- Who renders a component: `[["declarations",{"name":"Dialog","exported":true}],["sources",{"kind":"jsx"}]]` returns the `site:jsx` render sites; add `["container"]` for the rendering declarations. `sources({"kind":"calls"})` never returns JSX renders, and `React.lazy` or other dynamic renders are not resolved to a target.

### 2. Chain steps

Pass a single JSON step list (`{"v":1,"steps":[...]}` or `[[...], ...]`) combining narrowing, relation traversal, and filtering:

- **Narrowing:** `files`, `declarations` (`kind`, `name`, `qualifiedName`, `exported`), `members` (`name`), `sites` (`kind`: `call` | `construct` | `reference` | `type-reference` | `import` | `use` | `literal` | `jsx` | `test-module` | `unsafe` | `lint-attribute` | `ignored-test` | `initializer`, `target: { name, file }`, `text`, `textIncludes`), `packages` (`kind`, `name`, `glob`), `extensions` (`kind`, `name`).
- **Following:** `targets`, `sources` (`{ kind }`: `calls` | `jsx` | `imports` | `re-exports`, plus the extension links `entry-module`, `exposes`, `style-origin`, `extension-link`; default: calls, constructions and references), `imports` (`{ typeOnly }`), `importedBy` (`{ typeOnly }`), `reachable` (`{ typeOnly }`), `heritage` (`"extends"` | `"implements"`), `container`, `dependencies` (Rust crates).
- **Filtering:** `where` (`{ attrs }` or `{ modulePathPrefix }`), `provider` (`"typescript"` | `"rust"` | `"wgsl"` | `"python"` | `"go"` | `"ruby"` | `"yaml"` — covering TypeScript/JavaScript (TS/JS), Rust, WGSL (as Naga IR), Python, Go, Ruby, and YAML).

TypeScript aliased call inside a multi-line function (skips comments and string literals):

```sh
arch-engine query --rev HEAD --one '[
  ["files", "src/audio/**"],
  ["declarations", { "kind": "function", "name": "encodeSpectrum" }],
  ["sites", { "kind": "call", "target": { "name": "beginRenderPass" } }]
]'
```

Rust function declaration and string literal inside it:

```sh
arch-engine query --dir . --one '[
  ["files", "crates/render/src/**"],
  ["declarations", { "kind": "function", "name": "encode_spectrum" }],
  ["sites", { "kind": "literal", "text": "begin_render_pass" }]
]'
```

### Query gallery

One question per step family. Each line is the `steps` array of a query over [the gallery fixtures](../../examples/05-query-gallery/fixtures); the [expected answers](../../examples/05-query-gallery/expected.json) are keyed by the same names. Run one with:

```sh
arch-engine query --dir examples/05-query-gallery/fixtures '<steps>'
```

| Question (key) | Steps |
| --- | --- |
| Which files make up a crate? (`crate-files`) | `[["files",{"glob":"**","crate":"render"}]]` |
| What functions does `src` export? (`exported-functions`) | `[["files","src/**"],["declarations",{"kind":"function","exported":true}]]` |
| What are the variants of an enum? (`enum-variants`) | `[["files","crates/bus/**"],["declarations",{"name":"Kind"}],["members"]]` |
| What is declared under a Rust module path (`modulePath`)? (`module-path`) | `[["files","crates/render/**"],["where",{"modulePathPrefix":"crate::gpu"}],["declarations"]]` |
| Where is `unsafe` code? (`unsafe-blocks`) | `[["files",{"glob":"**","crate":"render"}],["sites",{"kind":"unsafe"}]]` |
| Which tests are ignored? (`ignored-tests`) | `[["files","crates/**"],["sites",{"kind":"ignored-test"}]]` |
| Where is a string written in Rust? (`string-literals`) | `[["files","crates/**"],["sites",{"kind":"literal","textIncludes":"ready"}]]` |
| Which functions call this one? (`callers`) | `[["files","src/**"],["sites",{"kind":"call","target":{"name":"totalArea"}}],["container"]]` |
| Who calls this declaration? (`call-sources`) | `[["files","src/**"],["declarations",{"name":"writeRecord"}],["sources",{"kind":"calls"}]]` |
| What does an entry point load at run time? (`runtime-closure`) | `[["files","src/main.ts"],["reachable",{"typeOnly":false}]]` |
| What does a class implement? (`implements`) | `[["files","src/**"],["declarations",{"name":"Circle"}],["heritage","implements"]]` |
| Which workspace crates does a crate depend on? (`crate-dependencies`) | `[["packages",{"kind":"crate","name":"render"}],["dependencies"]]` |
| Which Cargo lints are set, and where? (`cargo-lints`) | `[["extensions",{"kind":"cargo-lint"}]]` |
| Where is a YAML key set? (`yaml-keys`) | `[["files","config/**"],["declarations",{"name":"timeout"}]]` |
| Which Cargo manifests exist? (`manifests`) | `[["repositoryFiles","**/Cargo.toml"]]` |

String literals are collected for Rust, not TypeScript: the TypeScript query answers with a `not-collected` limit. Two things need the API rather than the CLI, and [`run.mjs`](../../examples/05-query-gallery/run.mjs) shows both:

- **WGSL composition.** A shader that relies on a shared preamble reports `parse-error` alone. Give `wgsl` a rule: `compose: [{ shaders: ["shaders/tint.wgsl"], preamble: ["shaders/preamble/palette.wgsl"] }]`.
- **Required anchors.** A [gate](../../examples/05-query-gallery/gate.cjs) rule that depends on one declaration names it in `anchors`; renaming it fails the rule with `anchor-missing`.

### Worked examples

The paths and names are synthetic; the runnable scripts and their expected outputs are under [`examples/`](../../examples/). Standard ESLint import rules lack the coverage evidence these gates record (population minimums, graph coverage, and fail-closed `limits` on unresolved or uncollected facts).

**1. Transitive reachability ban with `minPopulation` and `failOn.incomplete`** ([`examples/01-worker-reachability/`](../../examples/01-worker-reachability/run.mjs)):

```ts
import { finding } from "arch-engine/core";
import { openEngine, typescript } from "arch-engine/engine";
import { runGate } from "arch-engine/gate";
import { captureDirectory } from "arch-engine/snapshot";

const engine = openEngine(captureDirectory(".", "repo"), { providers: [typescript({ tsconfig: "tsconfig.json" })] });
const census = runGate(engine, {
  rules: [{
    id: "worker-no-dom",
    scope: (q) => q.files("src/worker/**"),
    target: (q) => q.files("src/dom/**"),
    minPopulation: 1,
    locations: ["src/dom/**"],
    check(_subjects, view) {
      return view.query().files("src/worker/**").reachable().files("src/dom/**").all().items.map((mod) =>
        finding("worker-no-dom", mod.location.file, `worker/** transitively reaches ${mod.location.file}`, "Isolate workers from DOM.", "Move shared code out of src/dom/**."),
      );
    },
  }],
  gating: ["worker-no-dom"],
  failOn: { incomplete: true },
});
```

The gate fails when a worker transitively reaches the DOM, when `minPopulation: 1` finds no workers, or when the declared DOM target matches no files. The `failOn.incomplete` option also catches unresolved imports that could hide a path.

If the rule depends on a particular declaration, declare it as an anchor. For example, use `anchors: { render: (q) => q.files("src/dom/**").declarations({ name: "renderDom" }) }` and read `render` from the third argument to `check`. Renaming `renderDom` fails a gating rule even if `target` still finds the DOM files. The census identifies missing, ambiguous and incomplete anchors and shows the location of each resolved anchor.

**2. Rust call ban scoped to hot loops and the alias limit** ([`examples/02-rust-hot-loop/`](../../examples/02-rust-hot-loop/run.mjs)):

```ts
const hotCalls = view.query().files("src/**").sites({ kind: "call" }).where({ attrs: { inLoop: true, inCfgTest: false } }).all().items
  .filter((site) => /(?:^|[.:])create_pipeline$/u.test(site.text ?? "") && String(site.attrs?.enclosingFunction ?? "").startsWith("draw"));
```

Rust resolves bare and qualified function and macro calls through the captured crate, module, and `use` graph. Method calls and calls through expressions or local function-pointer aliases can remain unresolved; an alias such as `let build = Device::create_pipeline; build(device)` keeps the call spelling `build`. Target filters match resolved relations only, so inspect unresolved call relations before treating a zero target result as proof that no call exists.

**3. WGSL duplicate and trivial helpers from Naga IR, failing closed on missing IR** ([`examples/03-wgsl-naga-helpers/`](../../examples/03-wgsl-naga-helpers/run.mjs)):

```ts
const irDecls = engine.query().files("shaders/**/*.wgsl").declarations().where({ attrs: { helperEquivalenceVersion: "naga-30.0.2-v1", isTrivial: false } });
const trivial = engine.query().files("shaders/**/*.wgsl").declarations().where({ attrs: { isTrivial: true } });
```

The labelled `canonicalForm` remains available for existing consumers. To compare helper bodies together with the callees, types, globals, and constants they reach, select `helperEquivalenceVersion: "naga-30.0.2-v1"` and group by `attrs.helperEquivalenceForm`; combine it with `isTrivial: false` to exclude trivial helpers. Missing or incomplete helper forms make `.expect(0)` fail with a scoped `not-collected` limit, including when a bridge predates this form.

**4. TypeScript exact compiler-resolved caller set across a barrel re-export and path alias** ([`examples/04-ts-barrel-alias-callers/`](../../examples/04-ts-barrel-alias-callers/run.mjs)):

```ts
import assert from "node:assert/strict";
import { openEngine, typescript } from "arch-engine/engine";
import { captureDirectory } from "arch-engine/snapshot";

const engine = openEngine(captureDirectory(".", "repo"), { providers: [typescript({ tsconfig: "tsconfig.json" })] });
const calls = engine.query().files("src/**").sites({ kind: "call", target: { name: "saveDraft", file: "src/core/legacy-store.ts" } });
const allowed = ["src/app/direct.ts:4", "src/app/via-barrel.ts:6"];

const verdict = calls.expect(allowed.length); // returns { ok, message, limits }; it does not throw
assert.ok(verdict.ok, verdict.message);
assert.deepEqual(calls.all().items.map(({ location }) => `${location.file}:${location.line}`), allowed);
```

This finds direct `@core/*` alias imports and renamed barrel re-exports (`export { saveDraft as persistDraft }`) while skipping same-named local helpers, comments, and string literals. Before retiring an API, also query `importedBy()` on the module and its barrels and check `limits`, `truncated`, and `limitsTruncated`: computed `import()` specifiers, string-keyed access, and external consumers remain outside the snapshot. `ok` is false on a wrong count and on `not-collected`, `uncaptured`, `parse-error`, or unresolved imports on import and reverse steps; `.one()` / `.oneResult()` throw `QueryError` (`none`, `several`, or `not-collected`). Scope mixed-language queries with `files(...)` so unrelated providers do not add `not-collected` limits.

### 3. Run `--explain` / `.explain()` on zero or several results

When `--one` exits `1` (or `.one()` throws `QueryError`), do **not** drop to `grep` or `readFile`. Read the step `trace`, `relaxed` counts, and `limits` (`--explain`):

- **On zero (`none`)**: the first step whose `count` dropped to `0` carries `relaxed` (`count`, `places`, `selected`), showing what that step matches across the rest of the snapshot without the narrowing before it. Widen or correct that step.
- **On several (`several`)**: `places` lists up to 10 colliding locations (`file:line`). Add `files(...)`, `qualifiedName`, or an enclosing `declarations(...)` step and re-run.
- **On `limits`**: a missing fact family or unavailable parser across the seven providers (TypeScript/JavaScript (TS/JS), Rust, WGSL (as Naga IR), Python, Go, Ruby, and YAML) and listed text-only languages is reported as `not-collected`, never as an empty zero. Rust resolves bare and qualified function and macro calls when the captured crate/module/`use` graph identifies one target; refused calls remain call relations and can add `unresolved-call` limits to target and traversal queries. A recorded Rust method name rules out differently named dispatch, while expression calls remain unknown. Python resolves scope-aware imports and calls; refused aliases can add `unresolved-call` limits. Go and Ruby keep import and call targets `not-collected`. WGSL (as Naga IR) omits authored call sites, and missing optional Cargo TOML parser or listed languages without grammars report `not-collected`. Check `unresolved-call`, `unresolved-import`, `unresolved-use`, `uncaptured`, `dependency-types-off`, and `parse-error` limits before trusting an empty set.

### 4. Write a provider extension instead of `readFile` + string search

When no built-in step exposes a fact you need, register a provider extension inside `openEngine`. In querying contract version 2, replace the project lookup with `requireQuerySession(context)` and use `session.ast` for compiler guards. This extension collects custom JSX tags from the selected files.

```ts
import { engineExtension, openEngine, typescript } from "arch-engine/engine";
import { defineFactKey, requireQuerySession, type CompilerNode } from "arch-engine/querying";

const key = defineFactKey<{ file: string; line: number; column: number; tag: string }>("custom-tag");

const customTags = engineExtension(
  {
    key,
    cacheKey: "custom-tag-query:v2",
    collect(context) {
      const session = requireQuerySession(context);
      const { ast } = session;
      return context.sourceModules.flatMap(({ filePath }) => {
        const tags: { file: string; line: number; column: number; tag: string }[] = [];
        const visit = (node: CompilerNode): void => {
          if (ast.isJsxOpeningElement(node) || ast.isJsxSelfClosingElement(node)) {
            const tag = node.tagName.getText();
            const { file, line, column } = session.positionOf(node.tagName);
            if (tag.includes("-")) tags.push({ file, line, column, tag });
          }
          node.forEachChild(visit);
        };
        const source = session.sourceFor(filePath);
        if (source) visit(source);
        return tags;
      });
    },
  },
  (facts) => ({
    families: ["extension"],
    entities: facts.map((fact) => ({
      id: `typescript:extension:${fact.file}#${fact.tag}@${fact.line}:${fact.column}`,
      kind: "extension",
      subkind: "custom-tag",
      name: fact.tag,
      location: { file: fact.file, line: fact.line, column: fact.column },
      provider: "typescript",
      certainty: "syntax",
    })),
    relations: [],
  }),
  "custom-tag-normaliser:v2",
);

const engine = openEngine(snapshot, { providers: [typescript({ tsconfig: "tsconfig.json", extensions: [customTags] })] });
const tags = engine.query().extensions({ name: "my-tag" }).all();
```

An extension runs inside the provider's parser/compiler session over the captured snapshot, preserves store caching when both `FactQuery.cacheKey` and `EngineExtension.cacheKey` are set, and surfaces raw facts via `engine.facts(key)` or normalised entities via `.extensions(...)`.
