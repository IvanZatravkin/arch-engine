# One capture for several v1 queries

arch-engine reads a repository state and answers questions about it: code, changes, history, measurements, tags and rules.

## Private exchange with the native binary

`arch-engine query --batch -` reads one UTF-8 JSON document from stdin through EOF.
`arch-engine query --batch @batch.json` reads the same document from a regular file.
Apply the existing 1 MiB cap to the whole input. Reject repeated or mixed options.
Use the existing CLI error path (stderr, status 1, no partial answers).
With `ARCH_ENGINE_BATCH_TIMINGS=1`, stderr also gets lines `batch <phase> <us>`: microseconds since the start,
written when the phase ends. `load` ends when the code is read and the model of `near` is open, `open`
when the graph is built, `answer` when its questions are answered and `free` when its memory is given
back. Questions that need different data get a graph each, so the last three can repeat.
Reject unknown envelope, capture and question keys, blank strings, empty questions,
duplicate IDs, a different version or build and invalid recipes before capture.
Build is the exact ARCH_ENGINE_SOURCE_SHA256 embedded by crates/arch-engine-host/build.rs.
Include a line `Batch build <hash>` in query help for authors and installation scripts.
Capture needs repo and head. Head is a revision, `:staged` (the index) or `:working`
(the files on disk); no Git ref may contain `:`. Optional base, inputs and integer historyLimit (1..10000,
default 200) mean the same as the single query flags. For a state, base must be a commit,
and history and coverage need a commit; these errors are exact:
`base must be a commit; :staged and :working are only valid as head.` and
`X needs a commit; head is :staged.` (or `:working`). Optional `texts` is a list of globs
relative to repo, whose text comes back from the same state. Optional `renamesFrom` is a commit: the
reply's `renames` then maps each file renamed since it (`git diff -M`), new path to old, relative to repo. Optional `capture.project` selects
a captured TypeScript configuration by repository-relative path. Omit it for the default.
Each question needs id and query. Accept optional use "search" only. Query is existing v1.
Return one compact JSON line in request order. Snapshot is the resolved commit id, or the
tree id of a staged or working state. `state` is `{kind, head}`: kind is commit, staged or
working, and head is the commit the state is built on (null before the first commit).
`reading` says where the code came from: `new` when it was read for this request, `stored` when a saved
reading of the same content was used. It is left out when the plan keeps no readings (`inventory`, or
only some Rust files). The answers are the same either way.
A program that builds on the crates shares the saved readings of the same engine build, which doesn't
cover that program's own `Cargo.lock`: keep the versions of the parsers there equal to the engine's.
`texts` appears only when asked: each listed file matching a glob maps to its text, or null
when listed but not readable.
Example for a repository with one listed file and a glob that matches nothing (illustrative hashes)

```json
{
    "version": "batch-1",
    "build": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "capture": { "repo": ".", "head": "HEAD" },
    "questions": [
        { "id": "none", "query": { "v": 1, "steps": [["repositoryFiles", "absent.ts"]] } },
        { "id": "zero", "query": { "v": 1, "steps": [["repositoryFiles"], ["limit", 0]] } }
    ]
}
```

```json
{
    "version": "batch-1",
    "build": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "snapshot": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    "plan": "inventory",
    "results": [
        { "id": "none", "counts": [0], "items": [], "limits": [], "unmeasured": [] },
        { "id": "zero", "counts": [1, 0], "items": [], "limits": [], "unmeasured": [] }
    ],
    "errors": [],
    "exit": 0
}
```

Counts are the number of surviving items after each step, including zeros.
With default configuration each answer after removing id and counts equals the single QueryResult, including all
existing item fields, locations, limits and unmeasured IDs. No extra source or graph dump.
A single query prints `reading` beside these fields, in the same object. A batch has it once, beside
`results`. Remove it before you compare the two.
Limits and unmeasured entries are gaps, even when there are zero results. Keep them intact.
If an answer is empty and has neither, the first step that found nothing is checked. If it can't
follow anything that the step before it selected, or if it knows that it was given a name nobody
has or that files which could match were not read, the answer gets one `not-collected` limit,
of provider `repository`, which says so and what to ask instead.
Plan names the requested collection mode, inventory, imports, values or full. The values
plan adds targeted TypeScript compiler reads to the import graph. For Rust it parses
only the requested files when every question is `files('path.rs').listEntries({ rust: 'mod' })`
with a literal file path or a standalone `repositoryFiles` query. Rust globs, additional
steps, mixed language questions or explicit capture inputs require full collection for
Rust values. Uncaptured entries remain visible on narrow plans.
When `plan` is `"full"`, `planReason` explains why. The engine returns evidence and leaves
verdicts to the caller.

## Installed package entry point

Import from `arch-engine/query` (`query`, `fromJSON`, `run`, `rule` and their types), or run `arch-engine query --batch -|@file` directly. `run(capture, questions)` omits `{ binary, build }` by default: it takes the program inside the package and reads and caches `Batch build <sha256>` from `query --help`. Passing `{ binary, build }` explicitly continues to work, including when `clients/query/` is copied outside `node_modules` for Node type stripping. `ARCH_ENGINE_BINARY` names another program: an absolute path to a regular file. If there is no program for this system, or it is missing, `run` and `arch-engine` say so and stop.

## Rank rows by a text

The step `["near", "crop a box"]` orders the rows of the steps before it by how close their text is to
the question. It is never the first step. Instead of the text it takes an object with `text`,
`by` (`meaning`, the default, or `words`), `wait` and `as`, a name for the attributes other than `near`.

- `near.score` is higher for a closer row. Compare scores only within one answer: the two ways to rank
  have different scales.
- `near.line` is the line in the row's file where the closest passage starts.
- `near.by` is the way that was used, `meaning` or `words`.

A row without a score comes last, keeps its order and has its ID and `near.score` in `unmeasured`.
One limit `not-collected` says why a question about meaning was ranked by words: the model is missing,
damaged or can't be opened, or too many vectors are missing and `wait` isn't true. Another says that the
question has no word to rank by. A program that embeds the engine without a ranker gets the rows in
their old order and a limit. One that is built on the crates without the feature `meaning` ranks by
words, and the limit of a question about meaning says so.

## Restrict imports between folders

Save this as `boundary.mts` beside the client outside node_modules. The `links` step
returns one item for each resolved import or re-export occurrence, including type-only
and external links. `location` is the source site, `name` is the source specifier, and
`attrs` has `target: string | null`, `external: boolean`, `typeOnly: boolean` and
`namesOnlyTypes: boolean`. The last flag describes the syntax. For a runtime boundary,
use `typeOnly: false` and keep the gaps. Unknown emit settings can leave a named
gap even when the target is known.
An external link has a null target. Unresolved sites stay in `limits` as import gaps.
Captured workspace dependency declarations and, for erased imports, npm registry
type entries can establish this boundary after checking local mappings.
An inferred source link has `certainty: "inferred"` and `attrs.inferredFrom` of
`outDir`, `exports/outDir`, `css-wrapper` or a served path described below.
Cycle witnesses using these links also have inferred certainty and retain
`inferredFrom` on the corresponding sites.
The step `["links", {"unresolved": true}]` also returns imports whose target wasn't
found, with `resolved: false`. Python imports of project files appear in plain `links`
with one row per import statement and target file; with this option, Python has one row
per imported name. After
`["sites", {"kind": "import"}]`, TypeScript's `import './missing'` is not returned, so
start from `files`.

In Rust a path written in full, such as `crate::b::show()` or a field of type
`lamp_core::bulb::Bulb`, links its file to another without a `use`. Each such path and target
gives one row per file at its first place, with `subkind: "path"` and the path in `name`.
`imports`, `importedBy`, `reachable` and `cycles` follow these links too, as do `targets` and
`sources` with `kind: "imports"`. The target is the file of the last module on the way, as for a
`use`. There is no row when that is the file itself, or when a `use` that links the same file
brings the first name, as in `Bulb::new()` after `use lamp_core::bulb::Bulb`. The place is the
first one outside of macros, if there is one. `name` leaves out `r#`.

- A path that starts at `crate`, `self`, `super`, a crate of the repository or a declared module and
  leads nowhere gives the limit `unresolved-use`. Only names up to the first one after the last
  module count, so `Bulb::missing` gives none. Only steps that follow these links show it, and only
  for the modules they follow: `links` after `sites({ kind: 'use' })`, or `targets` after
  `declarations`, doesn't.
- A crate of the repository is one that the package depends on in its manifest.
- Behind `#[cfg]` there is no such limit, whether the path stands in code with that attribute or
  leads through a module that has it. If the module is known, the link is there.
- In a macro call or `macro_rules!` body that can't be read, a path with a known module gives a link
  with `certainty: "inferred"` and `attrs.inferredFrom: "macro"`, also if only its last name is
  missing in that module. Other paths there are left out, also those that the macro completes, such
  as `crate::$part::show`.
- In a `macro_rules!` body `self` and `super` mean modules of the file that calls the macro. Such a
  path gives no link but the limit `unresolved-use`, also behind `#[cfg]`, once a file with the
  first path. `$crate::b::show` keeps its link.
- Left out without a limit: paths in attributes, and paths whose first name is unknown, such as
  a library that `[lib] name` calls otherwise than its package.

Rust files have no links to packages outside the repository. With `external: true`, `imports`,
`importedBy` and `reachable` say so by the limit `not-collected`, `importedBy` whenever the
repository has Rust files. Ask `packages` or `sites({ kind: 'use' })` instead.

Both `links()` and `cycles({details: true})` report each import gap's source location,
including its column, whether it is type-only, its specifier, and its reason. For a
computed import, the specifier is the source expression. `outside-package` means the
resolver already ruled out a local alias or path mapping.
TypeScript import rules need a captured `tsconfig.json` or `capture.project` selecting
a captured config. Without either, the result is `unknown`.

```ts
import { query } from './builder.mjs';
import { rule, run, type Answer } from './run.mjs';

const [binary, build, repo, head] = process.argv.slice(2);
if (!binary || !build || !repo || !head) throw new Error('Supply BINARY BUILD REPO HEAD');
const source = 'src/a';
const forbidden = 'src/b';
const under = (file: string, folder: string) => file === folder || file.startsWith(`${folder}/`);
const { results } = await run(
    { repo, head },
    [
        {
            id: 'links',
            query: query()
                .files([`${source}/**/*.ts`, `${source}/**/*.tsx`])
                .links(),
        },
    ],
    { binary, build },
);
const pointsIntoB = (item: Answer['items'][number]) => {
    const target = item.attrs?.target;
    return under(item.location.file, source) && typeof target === 'string' && under(target, forbidden);
};
const offending = results[0].items.filter(pointsIntoB);
const { status, repair, setAside } = rule(
    results,
    (answers) => answers[0].items.some(pointsIntoB),
    'Code in src/a may not import src/b.',
    'Move the shared code behind an allowed module.',
);
const places = offending.map((item) => item.location);
console.log(JSON.stringify({ status, repair, setAside, places }));
```

## Find import cycles and apply a rule

Save this as `circles.mts` beside the client outside node_modules. Run
`node circles.mts BINARY BUILD REPO HEAD` with a trusted binary and its build hash.

```ts
import { query } from './builder.mjs';
import { rule, run } from './run.mjs';

const [binary, build, repo, head] = process.argv.slice(2);
if (!binary || !build || !repo || !head) throw new Error('Supply BINARY BUILD REPO HEAD');
const { results } = await run(
    { repo, head },
    [
        {
            id: 'circles',
            query: query().files(['**/*.ts', '**/*.tsx']).cycles({ details: true, self: true }),
        },
    ],
    { binary, build },
);
const cycles = results[0].items;
const { status, repair, setAside } = rule(
    results,
    (answers) => answers.some((a) => a.items.length > 0),
    'Circular imports can make initialization depend on load order.',
    'Move shared definitions into a module both sides can import.',
    [],
    (gap) => (gap.reason === 'outside-package' ? 'Only imports inside this project count.' : undefined),
);
const places = cycles.map((item) => ({ location: item.location, path: item.attrs?.path }));
console.log(JSON.stringify({ status, repair, setAside, places }));
```

Pass the query recipe as JSON to `report facts --query` at the same revision.
If you set `capture.project`, pass that path to `--project` too.
The `cycles` step follows runtime imports, re-exports and written Rust paths between selected modules.
Optional `owners` and `groups` map every selected file path to a nonblank label.
Search stays within each owner and groups files before finding cycles. By default
each file is a vertex. Set `self: true` to include a file importing itself.
Each cyclic component gives one row with its owner, members, shortest closed path
and all import sites for each hop in `attrs`.

With `details: true`, cycle import gaps include the same source `location`, `typeOnly`,
`specifier`, and `reason` fields as `links()`. Whole-clause `import type` and `export type`
never participate. With `verbatimModuleSyntax`, an import or re-export naming only
inline types has `namesOnlyTypes: true` and `typeOnly: false` in `links()`. It also
appears in `imports({ typeOnly: false })`.
`require.resolve()`, `import.meta.resolve()` and standalone `new URL()` only resolve addresses, so they add no edges.

For `createRequire(new URL('../lib/', import.meta.url))`, a relative load starts
in `../lib/`. A relative base such as `../lib/stub.js` uses the same directory.
Computed bases remain gaps. A worker can use a single-use local URL constant or
a literal passed to a helper like `p => new URL(p, import.meta.url)`.
For root-relative worker and dynamic import paths, a captured
Rsbuild `server.publicDir.name` can identify the served directory. The link records
`publicDir` for a captured file or `publicDir/copy` for a copied file without imports.
`publicDir/heredoc` and `publicDir/wasm-bindgen` identify generated output paths.
When the output body is missing, cycle queries retain a `not-collected`
limit for its dependencies even when the caller's direct link is known.
arch-engine reads the configuration and build scripts without executing them.

`rule` keeps all answers and accepts optional project gaps followed by a `setAside` callback.
The callback sees detailed import gaps and located value-export and list-entry gaps. Returning a nonblank reason
records that project decision in `setAside`, grouped with a count. `undefined` or a blank
reason leaves the gap unknown. Every other limit, unmeasured entry, and project gap remains
unknown. A true decision gives `violation`. Otherwise the result is `clean` only when no
unresolved evidence remains.

## Include plain JSX tags

`sites({ kind: 'jsx' })` selects component uses. Add `includeIntrinsic: true`
to include tags such as `<div>` when checking where JSX appears.

## Register each exported value once

Use this after the same imports and argument checks as in boundary.mts. Both steps
follow an opening `files` selection. Use one question per type and one per list.

```ts
const { results } = await run(
    { repo, head },
    [
        { id: 'values', query: query().files('rules/**/*.ts').valueExports({ file: 'types.ts', name: 'Check' }) },
        { id: 'list', query: query().files('registry.ts').listEntries('checks') },
    ],
    { binary, build },
);
const [values, list] = results;
const complete = (a: Answer) => !a.limits.length && !a.unmeasured.length;
const expected = new Map(
    values.items.flatMap(({ attrs }) =>
        attrs?.identity && attrs.match && !['other', 'unknown'].includes(attrs.match)
            ? [[attrs.identity, attrs.declaration] as const]
            : [],
    ),
);
const seen = new Set<string>();
const hits = [];
for (const { attrs, location } of list.items) {
    const id = attrs?.identity;
    if (!id) continue;
    if (seen.has(id)) hits.push({ location, repair: 'Remove duplicate' });
    else if (!expected.has(id) && complete(values)) hits.push({ location, repair: 'Remove extra' });
    seen.add(id);
}
if (complete(list))
    for (const [id, location] of expected) if (!seen.has(id)) hits.push({ location, repair: 'Register missing value' });
const result = rule(results, () => hits.length > 0, 'Every check must run once.', 'Update checks.');
console.log(JSON.stringify({ hits, result }));
```

`valueExports` takes the exact project-relative file and exported name of the type.
Each `value-export` has its public name and export location. `attrs.match` distinguishes
an explicit `annotation` or `satisfies` naming the type symbol from an assignable
`inferred` value, a definite `other` or an `unknown`. The example counts structural
matches. Projects requiring explicit declarations can report inferred matches separately.

Explicit matches follow non-generic type aliases even when a value shares the name.
When a captured alias depends on missing types, a `const` initialized directly with
an object literal can still establish `other` if the compiler rejects assignment
and the literal lacks a required property declared on the target. Spreads,
computed keys, casts and union-valued expressions cannot establish that omission.
For an unknown value, `reason` is `missing-type-input` when a direct reference or
alias leads to a missing import. Then `specifier` names the module and `targetFile`
names the importer. An unresolved type name gives `unresolved-type` with the name
in `specifier`. Untraced cases give `unknown-type`.

`listEntries` reads one top-level variable per selected file. It reads array elements
and object or Record properties in source order, including shorthand. Parentheses,
assertions, satisfies and the standard Object.freeze can wrap the literal. Each
`list-entry` gives the source expression, use location, zero-based position in
`attrs.index` and static object key in `attrs.key` when known.

Spreads of matching array or object literals expand in place, including through
const aliases and imports. Repeats and colliding keys keep separate positions
before merging. For contributed rows, `location` points to the outer spread,
`attrs.entry` to the original element or property and `attrs.spreads` lists each
spread's `location` from outermost to innermost. A named source also carries the
original binding's `name` and `declaration` there. A key like `red: make()` is
visible even when the call result has no known value identity and leaves a gap.
This describes initializers only. Computed keys, unresolved spreads, cycles and
expansions beyond the reader's work or depth budget leave gaps. Each unresolved
spread keeps one position, so subsequent indices count reported entries.

Resolved rows on both sides carry `attrs.declaration` and an opaque `attrs.identity`
for the defining declaration within this capture. Imports and re-exports can change
names without changing identity. An unreadable type, ambiguous list, unresolved
slot or possibly overwritten key leaves a gap. Slots without an identity still have
a position. A missing file selection also blocks clean. The example checks absence
only against a complete opposite answer and keeps known repeats even beside gaps.
Project reasons remain visible in the result. arch-engine does not verify those decisions.

## Check Rust module declarations against files

`listEntries({ rust: 'mod' })` returns one `list-entry` per readable top-level external
`mod` declaration, in source order, including repeats. Inline and nested modules are
excluded. Each row has the module identifier in `name` (`mod r#type;` gives `type`)
and its zero-based position among external declarations in `attrs.index`. Only a
relative string literal without backslashes in `#[path]` supplies `attrs.key`.
Rust rows have no TypeScript `attrs.identity`.
Without a `crate` or `kind` filter, this query reads matching captured Rust files
even when no crate root reaches them. Those filters require the module graph.

Choose a `repositoryFiles` glob that covers the registry's paths. This example checks
direct siblings. It maps plain names to sibling `.rs` files only for a `mod.rs` registry
and resolves literal paths relative to the registry.

```ts
import { posix } from 'node:path';
import { query } from './builder.mjs';
import { rule, run, type Answer } from './run.mjs';

const [binary, build, repo, head] = process.argv.slice(2);
if (!binary || !build || !repo || !head) throw new Error('Supply BINARY BUILD REPO HEAD');
const directory = 'src/feature/';
const registry = `${directory}mod.rs`;
const { results } = await run(
    { repo, head },
    [
        { id: 'files', query: query().repositoryFiles(`${directory}*.rs`) },
        { id: 'modules', query: query().files(registry).listEntries({ rust: 'mod' }) },
    ],
    { binary, build },
);
const [files, modules] = results;
const complete = (answer: Answer) => !answer.limits.length && !answer.unmeasured.length;
const expected = new Set(files.items.map((item) => item.location.file).filter((file) => file !== registry));
const seen = new Set<string>(),
    hits: string[] = [],
    gaps: string[] = [];
if (!expected.size) gaps.push('No files in the selected inventory');
if (modules.counts[0] !== 1) gaps.push('Expected one registry file');
for (const { attrs, name, location } of modules.items) {
    const key =
        typeof attrs?.key === 'string'
            ? posix.join(posix.dirname(registry), attrs.key)
            : posix.basename(registry) === 'mod.rs' && typeof name === 'string'
              ? posix.join(posix.dirname(registry), `${name}.rs`)
              : undefined;
    if (!key) {
        gaps.push(`Unmapped declaration at ${location.file}:${location.line}`);
        continue;
    }
    if (seen.has(key)) hits.push(`Duplicate ${key} at ${location.file}:${location.line}`);
    else if (complete(files) && expected.size && !expected.has(key))
        hits.push(`Extra ${key} at ${location.file}:${location.line}`);
    seen.add(key);
}
if (complete(files) && complete(modules) && !gaps.length)
    for (const file of expected) if (!seen.has(file)) hits.push(`Missing declaration for ${file}`);
const result = rule(
    results,
    () => hits.length > 0,
    'Every Rust file has one module declaration.',
    'Update the module registry.',
    gaps,
);
console.log(JSON.stringify({ hits, gaps, result }));
```

Repeated resolved paths remain violations even when another slot has a gap. Report an
extra only against a complete file inventory, and report a missing declaration only
when the module answer is complete and no other gaps remain. Empty inventories and
unmapped declarations stay gaps.

With `src/feature/alpha.rs` in the inventory and an empty `mod.rs`, complete answers
give `modules.counts` of `[1, 0]`. The rule returns `violation` with
`Missing declaration for src/feature/alpha.rs`. If `mod.rs` is missing,
`modules.counts[0]` is zero and the rule returns `unknown`.

`listEntries({ rust: 'mod' })` reads captured Rust syntax only. It does not evaluate
`cfg` or `cfg_attr`, expand macros, or compute paths. Those uncertain declarations and
parse errors remain located `list-entry` limits and prevent a clean result.
