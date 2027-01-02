# Query client guide

Use `run(capture, questions)` with `query()` from `arch-engine/query`. The reply has a `results` array in question order. Each result is an `Answer` with `id`, `counts`, `items`, `limits`, and `unmeasured`. Each item retains its `kind`, `provider`, `subkind`, location, name, and attributes. `counts` records survivors after each query step, so the count before a later `limit` remains visible. A limit about one file or one item of the captured code names it in `location`.

Rust returns facts and gaps; caller code decides. Missing or unmeasured data stays absent, or is `null` where the contract says so, with a `limits` entry. Capture inputs are explicit and lazy: activity, coverage, and tables load only when requested. The shell option `arch-engine query --inputs FILE` loads a checked head input manifest (restricted to files inside that manifest's folder); its loader is in `crates/arch-engine-host/src/inputs.rs`, while this guide covers the `--sources` JSON fields.

```js
import { query, run } from "arch-engine/query";
const repo = "/path/to/repo";
const base = "1111111111111111111111111111111111111111";
const head = "2222222222222222222222222222222222222222";
```

## What `head` names

`head` is a revision or one of two states:

- **A revision** (`HEAD`, a branch, a commit id) reads that commit's tree.
- **`':staged'`** reads the index: what `git commit` would record. Unmerged paths stop the read: `The staged state has N unmerged path(s), first: P. Resolve and stage them, or use :working.`
- **`':working'`** reads the files on disk. Untracked files that Git does not ignore are read too. Ignored files are never read, also when the ignore rule exists only in the index; an ignore file that can't be read stops the read. A file present on disk is read from disk, even if it is marked `skip-worktree` or `assume-unchanged`; a file absent under sparse checkout comes from the index. A changed file that a `filter.*` conversion applies to is not read: it counts as not checked (`filter-not-run`), so a check reports it rather than passing it. Secret files such as `.env` and known binary types are listed with an id, and their content is never stored.

Both states are written into a temporary folder that only you can read; it is removed at the end and on SIGINT or SIGTERM, and a hard kill can leave it behind. With a split index, reading refreshes the shared index file's timestamp, as any `git status` does; no content changes. A folder Git can't open, and anything else Git warns about, is reported as a gap. The client's file globs match lower-case extensions only, so a file such as `A.TS` is not checked.

For `:staged` and `:working`, `base` must be a commit (`base must be a commit; :staged and :working are only valid as head.`), and history and coverage need a commit (`X needs a commit; head is :staged.`).

The reply names what was read. `snapshot` is the commit id, or a tree id for a staged or working state. `state` is `{ kind: 'commit' | 'staged' | 'working', head }`, where `head` is the commit the state is built on, or `null` before the first commit. Pass `texts: ['.archlens/**/*.yaml']` (globs relative to `repo`) to get those files' content from the same state as `reply.texts`; a listed file that cannot be read is `null`.

## 1. History for all files in a period

```js
const {
  results: [activity, commits],
} = await run(
  { repo, head, base, historyLimit: 200, historyMode: "landings" }, // or 'direct'
  [
    {
      id: "activity",
      query: query().extensions({ kind: "git-file-activity" }),
    },
    { id: "commits", query: query().extensions({ kind: "git-commit" }) },
  ],
);
// Or attach activity to selected files:
query()
  .files("src/**/*.ts")
  .attach({ kind: "git-file-activity", as: "period" });
```

In a file-pattern list, `!` excludes matches in any order. Include at least one positive pattern.

```json
{
  "id": "activity",
  "counts": [1],
  "items": [
    {
      "id": "git-file-activity:src/render/frame.rs",
      "kind": "extension",
      "provider": "git-activity",
      "subkind": "git-file-activity",
      "name": "src/render/frame.rs",
      "location": { "file": "src/render/frame.rs", "line": 1, "column": 1 },
      "attrs": {
        "commits": 14,
        "pathCommits": 9,
        "added": 437,
        "deleted": 74,
        "firstChange": "2026-12-25T07:38:30Z",
        "lastChange": "2026-12-30T14:30:42Z",
        "evidence": [
          {
            "id": "3333333333333333333333333333333333333333",
            "title": "Clamp viewport",
            "authorDate": "2026-12-30T14:12:00Z",
            "commitDate": "2026-12-30T14:30:42Z"
          }
        ]
      }
    }
  ],
  "limits": [],
  "unmeasured": []
}
```

- `base` is exclusive and `head` inclusive. `historyLimit` defaults to `200` and must be an integer from `1` through `10000`; `0`, negative values, and values above `10000` reject the request before capture. `'landings'` walks first-parent commits; `'direct'` walks non-merge commits against each real parent.
- `firstChange` and `lastChange` use committer times. `evidence` holds up to 10 recent commits with author and commit dates. `pathCommits` counts the current pathname only; detected renames share one identity without counting deleted paths as second files.
- Commit rows have `kind: "extension"`, `provider: "git-activity"`, and `subkind: "git-commit"`. Their `id` is `git-commit:<full-sha>`, `name` is the full SHA, and attributes contain `title`, `authorDate`, and `commitDate`.
- Binary line counts are omitted with a gap. Missing or truncated history and undetected moves stay explicit in `limits`.
- Action: read recent `evidence` commits before editing frequently changed files to separate growth from repeated fixes.

## 2. Files that change together

```js
const {
  results: [pairs],
} = await run(
  { repo, head, base, historyLimit: 200, maxCommitFiles: 50 }, // positive int, default 50
  [
    {
      id: "pairs",
      query: query()
        .extensions({ kind: "git-file-pair" })
        .orderBy({ attr: "common", direction: "desc" })
        .limit(20),
    },
  ],
);
```

```json
{
  "id": "pairs",
  "counts": [42, 42, 20],
  "limits": [],
  "unmeasured": [],
  "items": [
    {
      "id": "git-pairs:19:src/render/frame.rs:src/render/shader.rs",
      "kind": "extension",
      "provider": "git-pairs",
      "subkind": "git-file-pair",
      "name": "src/render/frame.rs <-> src/render/shader.rs",
      "location": { "file": "src/render/frame.rs", "line": 1, "column": 1 },
      "attrs": {
        "left": "src/render/frame.rs",
        "right": "src/render/shader.rs",
        "common": 6,
        "leftCommits": 8,
        "rightCommits": 7,
        "leftShare": 0.75,
        "rightShare": 0.8571,
        "linked": false
      }
    }
  ]
}
```

- Commits touching strictly more than `maxCommitFiles` files are excluded before both `common` and own counts. `left` and `right` are canonical paths; shares are in `0..1`.
- `linked` is `true` for a measured direct import either way, `false` only when imports are completely measured on both sides, and `null` with a `limits` gap otherwise.
- Action: inspect `linked: false` pairs with high shares for hidden shared contracts or duplicated fixtures; treat `linked: null` as unknown.

## 3. Own data as JSON tables

```js
const tables = [
  {
    name: "render-times",
    key: "file",
    revision: head,
    date: "2026-12-30",
    origin: "bench-run",
    rows: [{ key: "src/render/frame.rs", values: { frameMs: 4.2 } }],
  },
  {
    name: "redone-notes",
    key: "file",
    revision: head,
    date: "2026-12-30",
    origin: "team-log",
    rows: [
      {
        key: "src/render/frame.rs",
        values: { cause: "missing-clamp", rounds: 2 },
      },
      {
        key: "src/render/shader.rs",
        values: { cause: "missing-clamp", rounds: 1 },
      },
    ],
  },
  {
    name: "commit-notes",
    key: "commit",
    revision: head,
    date: "2026-12-30",
    origin: "review-log",
    rows: [
      {
        key: "3333333333333333333333333333333333333333",
        values: { topic: "viewport" },
      },
    ],
  },
];
const {
  results: [noteRows, joined],
} = await run({ repo, head, base, tables }, [
  {
    id: "notes",
    query: query().extensions({ kind: "table-by-file", name: "redone-notes" }),
  },
  {
    id: "joined",
    query: query()
      .files("src/render/*.rs")
      .attach({ kind: "table-by-file", table: "render-times", as: "perf" })
      .attach({ kind: "table-by-file", table: "redone-notes", as: "notes" }),
  },
]);
```

```json
{
  "id": "notes",
  "counts": [2],
  "limits": [],
  "unmeasured": [],
  "items": [
    {
      "id": "data-table:table-by-file:0:0",
      "kind": "extension",
      "provider": "data-table",
      "subkind": "table-by-file",
      "name": "redone-notes",
      "location": { "file": "src/render/frame.rs" },
      "attrs": {
        "key": "src/render/frame.rs",
        "cause": "missing-clamp",
        "rounds": 2,
        "origin": "team-log",
        "date": "2026-12-30",
        "revision": "2222222222222222222222222222222222222222"
      }
    },
    {
      "id": "data-table:table-by-file:0:1",
      "kind": "extension",
      "provider": "data-table",
      "subkind": "table-by-file",
      "name": "redone-notes",
      "location": { "file": "src/render/shader.rs" },
      "attrs": {
        "key": "src/render/shader.rs",
        "cause": "missing-clamp",
        "rounds": 1,
        "origin": "team-log",
        "date": "2026-12-30",
        "revision": "2222222222222222222222222222222222222222"
      }
    }
  ]
}
```

- File keys are exact captured paths; symbol keys are declaration IDs; commit keys are full SHAs. Select a table by `name` for `extensions`, or by `table` and `as` for repeatable `attach`. Commit rows can attach to `git-commit` items.
- Scalar row values flatten into `attrs` with `origin`, `date`, `revision`, and `key`. `joinKey` and metadata names are reserved. Nothing in a table is executed.
- Bad or unknown keys, duplicates, revision mismatches, and collisions emit named `limits`; invalid rows do not silently win. Unknown keys can remain visible as unlinked table rows.
- Action: group `noteRows.items` by `attrs.cause` in caller code to list causes appearing twice and their files, or read `perf` and `notes` together on `joined`.

## 4. Test coverage (Rust `llvm-cov` and Jest/Istanbul)

```js
const {
  results: [rustCov, jsCov],
} = await run(
  {
    repo,
    head,
    llvmCov: { path: "/tmp/llvm-cov.json", root: repo, revision: head },
    jest: { path: "/tmp/coverage-final.json", root: repo, revision: head },
  },
  [
    { id: "rust", query: query().extensions({ kind: "llvm-by-function" }) },
    { id: "js", query: query().extensions({ kind: "jest-by-function" }) },
  ],
); // Both kinds also work with .attach({ kind: '...', as: 'coverage' }).
```

```json
{
  "id": "rust",
  "counts": [1],
  "limits": [],
  "unmeasured": [],
  "items": [
    {
      "id": "llvm-by-function:<declaration-id>",
      "kind": "extension",
      "provider": "coverage",
      "subkind": "llvm-by-function",
      "name": "clamp_viewport",
      "location": { "file": "src/render/frame.rs", "line": 42, "column": 1 },
      "attrs": { "hits": 7 }
    }
  ]
}
```

- `attrs.hits` is a nonnegative integer on matched declarations. The item’s `location` and `name` identify the function. Jest/Istanbul paths are absolute and must resolve under caller `root`; Rust reads an `llvm-cov` JSON export.
- Outside-root paths, missing files, revision mismatch, ambiguous declarations, and malformed JSON emit named `limits` entries. Unmatched rows omit `hits`; never treat a gap as zero.
- Action: inspect `hits === 0` functions only when no matching gap exists; ask whether the function needs a behavior test or has become dead code.

## 5. Find existing code and external JSX

```js
const {
  results: [matches, extJsx],
} = await run({ repo, head }, [
  {
    id: "search",
    query: query()
      .extensions({ kind: "export-index" })
      .text(["rate", "perhour"])
      .limit(10),
  },
  { id: "extJsx", query: query().extensions({ kind: "external-jsx" }) },
]);
```

```json
{
  "id": "search",
  "counts": [2, 2, 2],
  "limits": [],
  "unmeasured": [],
  "items": [
    {
      "id": "export-discovery:<declaration-id-1>",
      "kind": "extension",
      "provider": "export-discovery",
      "subkind": "export-index",
      "name": "formatRate",
      "location": { "file": "src/ui/formatRate.ts", "line": 18 },
      "attrs": {
        "signature": "export function formatRate(value: number): string",
        "doc": "Format a per-hour rate.",
        "usingFiles": 6,
        "joinKey": "<declaration-id-1>"
      }
    },
    {
      "id": "export-discovery:<declaration-id-2>",
      "kind": "extension",
      "provider": "export-discovery",
      "subkind": "export-index",
      "name": "rateWithoutDocs",
      "location": { "file": "src/ui/formatRate.ts", "line": 26 },
      "attrs": {
        "signature": "export function rateWithoutDocs(): void",
        "usingFiles": 0,
        "joinKey": "<declaration-id-2>"
      }
    }
  ]
}
```

An external JSX answer uses the same `Answer` envelope. Its item has `kind: "extension"`, `provider: "export-discovery"`, and `subkind: "external-jsx"`; `name` is the component selected by the compiler, `attrs.package` comes from its compiler target and uses the unique matching import subpath when available, `attrs.component` is the enclosing component, and `location` is the JSX site. The compiler relation supplies `targetName` and `targetFile`; rows keep the JSX site location.

```json
{
  "id": "external",
  "counts": [1],
  "limits": [],
  "unmeasured": [],
  "items": [
    {
      "id": "export-discovery:<jsx-site-id>",
      "kind": "extension",
      "provider": "export-discovery",
      "subkind": "external-jsx",
      "name": "Badge",
      "certainty": "compiler",
      "location": { "file": "src/ui/panel.tsx", "line": 24, "column": 7 },
      "attrs": {
        "joinKey": "<jsx-site-id>",
        "package": "@example/ui",
        "component": "Panel"
      }
    }
  ]
}
```

Unresolved or ambiguous targets stay in `limits`.

- `text` matches case-insensitive literal substrings (OR) on `name`, `attrs.signature`, and `attrs.doc`; this is words-only matching, with no meaning search.
- Ranking is exact name, part of name, signature, then doc. Within a tier: higher `usingFiles` first, unknown last, then file, line, and ID. The count for the text step remains visible before a later `limit` step.
- `export-index` covers TypeScript, Rust and Python. `doc` contains the first comment line and is omitted entirely when no doc comment exists. `usingFiles` counts distinct consumer files, including users reached through re-export barrels. A re-export (`pub use`) alone is no use, neither of the export nor of the modules in its path. A Rust module counts every other file with a path or import through it. The count is omitted with a gap when usage relations are incomplete.
- For Rust the count is exact only if no other uncounted Rust file contains the export's name, or a name it is re-exported under, outside comments and strings. Otherwise a limit says "lower bound" and names the first five files. A file where the name stands only at the end of a `pub use` path is not among them, unless the export is a module; any other mention is. For a trait, files that call a method with the name of one of its methods, or belong to a crate and import everything from a module that leads to it, count as well. For a module, every file that writes `super` counts as well if the module's name is a folder in its path or its `mod` stands somewhere inside the module. An enum whose variants a `pub use Enum::*` passes on is never exact, and the limit names the file with that `use`: who uses a variant need not name the enum. Two exports of one file with the same name are exact only if no other file contains that name. An unresolved `use` or a file in no crate elsewhere does not change that: the name search reads those files too, and in a file with a parse error or in no crate every word counts, comments included. A source that was not read, or a `mod` whose file is missing or is not a Rust file by its name (`#[path = "part.inc"]`), makes every count a lower bound.
- `usingFilesComplete: false` always comes with a limit that says why: one about this export, or a general one ("usingFiles may be incomplete: …").
- An answer carries the limits about its own rows and the general ones. Filtering `extensions` by `name` or `kind` drops limits about other rows, but keeps any about something that has no row. If a later step such as `where` leaves out more than five rows with limits, one limit gives their number and the first five names; an empty answer lists them all.
- Action: search `export-index` before writing a helper; use `external-jsx` to see which external components a wrapper renders.

## 6. TypeScript module `lineCount`

```js
const {
  results: [modules],
} = await run({ repo, head }, [
  { id: "tsLines", query: query().files("src/**/*.ts") },
]);
```

```json
{
  "id": "tsLines",
  "counts": [1],
  "limits": [],
  "unmeasured": [],
  "items": [
    {
      "id": "typescript:module:src/ui/formatRate.ts#<module>@1:1",
      "kind": "module",
      "provider": "typescript",
      "subkind": "production",
      "name": "formatRate.ts",
      "location": { "file": "src/ui/formatRate.ts", "line": 1, "column": 1 },
      "attrs": { "lineCount": 84 }
    }
  ]
}
```

- `lineCount` follows Rust semantics: newline count plus one for non-empty source without a trailing newline. It is omitted when source text is missing, never `0`.
- Action: combine `lineCount` with history or `usingFiles` in caller code to tell small helpers from large modules before scoping changes.

## 7. Start with tags in an hour

Comment-only code tags link TypeScript/JS, Rust, and WGSL code to a narrow topic vocabulary and your live project map without runtime cost when unrequested.

### What to tag first

Tag **word lists and numbers** first: a list of names, ids or keywords, a limit, a timing, a size. When a feature is removed, the compiler reports the code that no longer fits, but not a word left in a list or a number that only that feature needed.

A tag query is a place to start, not the full removal list. In one trial over five features, one topic query found 63 of their 122 files, and of 79 files named, 5 were wrong.

Write **at most one line per topic and file**, and let a script set the lines: a file-level tag (see below) covers every new export of its file. One repository went from 1,850 tag lines to 433 this way.

### 1. Tag comment syntax

Write one tag per comment line (or inside a block comment) with no trailing prose:

```ts
// @topic clamping
// @feature viewport-bounds
export function clampViewport(value: number): number {
  return value;
}

// Multiple values on one line:
// @topic [clamping, range]
```

- Supported languages: TypeScript/TSX/JS (`.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs`), Rust (`.rs`), and WGSL (`.wgsl`).
- **File-level tag:** top-of-file comment separated by a blank line from code, placed directly before `import`/`use`/`mod`/`package`/`enable`/`diagnostic`, or a Rust `//!` inner doc comment.
- **Declaration/member tag:** comment block directly above the target with no blank line in between (decorators, `#[...]` attributes, WGSL attributes, and modifier lines may sit between).
- Other `@` words such as JSDoc `@param`, `@returns`, `@deprecated`, or WGSL `@vertex`/`@group` are ignored.

### 2. Set up `.archlens/tags.yaml`

Keep 15–60 narrow, reusable topic slugs (`^[a-z0-9][a-z0-9-]*$`). Read feature IDs live from `.archlens/project-map/*.yaml` (both `tagsFile` and `mapDir` accept any project-specific path, relative to the repository or absolute; a path you name must exist, only the default may be absent, and a map id defined twice makes the status `unknown`) — never copy feature IDs or descriptions into `tags.yaml`:

```yaml
version: 1
topics:
  - id: clamping
    description: Clamp numeric values to minimum and maximum bounds.
    aliases: [bounds, saturate]
    example: src/math.ts#clampViewport
```

Optional custom dimensions go under `dimensions:`; reserved names (`feature`, `topic`, `features`, `topics`, `fileFeatures`, `fileTopics`, `tagCount`, `taggedDeclarations`, `language`, `joinKey`) are rejected.

### 3. Query tags

```js
import {
  loadTagRegistry,
  query,
  queryTags,
  suggestNearestTags,
  run,
} from "arch-engine/query";

const registry = await loadTagRegistry({ repo, head }); // map and tag list from the same state
const view = await queryTags({ repo, head }, registry); // throws if the two snapshots differ
view.list("topic"); // counts & files per registered tag
view.places("topic", "clamping"); // every occurrence
view.forPlace("src/math.ts", "clampViewport"); // tags at one file/symbol
suggestNearestTags(registry, "topic", "clamp"); // nearest registered slugs

// Or query raw extension items directly:
const {
  results: [tags],
} = await run({ repo, head }, [
  { id: "tags", query: query().extensions({ kind: "code-tag" }) },
]);
```

### 4. Run the project rules

```js
import { checkTagRules } from "arch-engine/query";

const report = await checkTagRules({
  repo,
  head, // a revision, ':staged' or ':working'; base must be a commit
  base,
  tagsFile: ".archlens/tags.yaml",
  mapDir: ".archlens/project-map",
  rules: { unknownValues: true, requireTags: true, duplicateHint: false },
});
```

`status` is `violation` if any error was found, `clean` only if every requested check is complete, and otherwise `unknown`. Each check reports `complete`, `checked`, `excluded` and `notChecked`, and `notChecked` names what was not checked and why. Import, call and `use` gaps don't touch the tag checks; a usage-count gap touches only the duplicate hint. An unclassified gap touches every check. A shader that cannot be parsed, for example one that needs a preamble no `wgsl.compose` rule gives it, still has its comment tags read; only the duplicate hint stays incomplete. The unit is one name exported as a value: its public name, its file and its kind. So each name of `export const {a, b} = …` counts for itself, and `export default name` is the same as `export { name as default }`. A name exported only as a type (`export type { A }`, an interface, a type alias) needs no topic; exporting it as a value later makes it new. Every new name is one of three things, counted in `stats`: a function or class, which needs a topic (`newExportedDeclarations`); provably not one, such as a literal or object (`newExportedNonFunctions`); or not decided (`newExportedUndecided`), which is listed under `missingTopic.notChecked` unless it has a topic. For a variable the compiler's type decides, so `export const f = make()` needs a topic when `make` returns a function; also when the variable's written type hides the function assigned to it. A call into a package whose types were not read stays undecided; only there does a wrapper's name (`memo`, `forwardRef`) say that it is a component. Its `notChecked` entry has a fixed `code`: `undecided-call` when the value is written as a call (`f()`, not `await f()`), `undecided-export` otherwise, so a project can decide which one blocks; `status` is `unknown` for both. A Rust `const` or `static` of a named type set from a path or call is undecided too. Another name for something that exists declares nothing and is not reported: `export { old as fresh } from "./old"` creates no new function. A name that the base exported from the same file is not new, however the code is formatted; nor after a move, when the base exported it from the file this one was renamed from (`git diff -M`). `report.leftOutByFolder` names tracked files that are never read because of their folder (`build/`, `dist/`, `coverage/`, unless below a `src` folder). `report.gaps` gives one line per cause (`summarizeGaps` applies the same summary to any reply), and `report.limits` keeps every row.

**What to block on.** Errors, plus the simplest rule for what was not checked: `report.checks.missingTopic?.complete === false`.

```js
const blocked = report.errors.length > 0 || report.checks.missingTopic?.complete === false;
```

An exported object with methods, `export const api = { run() {} }`, is not a function: it needs no topic.

**Known limits** of the new-export check. Not reported, although a function can be behind it:

- `export = x` in a `.cts` file.
- `var` declared inside a block and exported by name.
- `new globalThis.Function(…)`, taken for a value (`new Function(…)` is undecided).
- A Rust value of a struct that can be called through `Deref`.
- A public function in an `impl` of a public struct: it is not an export of its own.

Reported, although it is no function: a Rust `const` or `static` that is a raw pointer to a function.

Each rule is one check:

- **`unknownValues` (error):** flags unknown `@topic`/custom tag values (with nearest suggestions) and dangling `@feature` tags missing from `.archlens/project-map/*.yaml`.
- **`requireTags` (error):** flags new exported functions/components/classes lacking `@topic`, and new or `done` non-process map features with zero `@feature` placements.
- **`duplicateHint` (never an error, off by default):** compares newly added callables (exported or private) sharing `@topic` tags against existing same-language callables, ranked by `usingFiles`.

If the program is absent, `checkTagRules` rejects; it never returns `clean` without reading the repository.

### 5. Analyze feature removal

```js
import {
  analyzeFeatureRemoval,
  formatFeatureRemoval,
} from "arch-engine/query";

const removal = await analyzeFeatureRemoval({ repo, head }, "viewport-bounds");
console.log(formatFeatureRemoval(removal)); // pass { details: true } for individual declarations and limits
removal.snapshot; // the commit or tree that was read
```

Runs one batch query (`tags`, `files`, `links`, `decls`, `exports`) and formats five sections: **Tagged**, **Only observed users**, **Shared with others** (separating callers of tagged files from callers of untagged files in the same folders), **Untagged in area** (grouped per file by default, noting unread files), and **Unresolved links & limits** (grouped by kind by default). A file-level `@feature` tag on `mod.rs`, `lib.rs`, or `index.*` covers only that file, never sibling files.

Each "only observed users" row carries `complete`. It is `false` when a file or folder was not read, or an import or `use` is unresolved and not known to leave the repository (any reason except `outside-package`), so the list may be missing files.

**Caveat:** runtime registration, dynamic dispatch, string-keyed lookups, and build/config wiring are not visible to static imports. Package manifest entry points (such as `package.json` `bin`/`main`/`exports`) are not tracked by the engine. `"only observed users"` is a static observation, never a guarantee that code is safe to delete.

## 8. Who calls this method?

Asked of a Rust workspace that reads and renders reports:

```js
const {
  results: [callers],
} = await run({ repo, head }, [
  {
    id: "callers",
    query: query()
      .files("crates/report-model/src/doc.rs")
      .declarations({ name: "truthy" })
      .sources({ kind: "calls" }),
  },
]);
```

The answer lists 48 callers (`counts` is `[1, 1, 48]`) and two limits about calls. This is the first:

```json
{
  "provider": "rust",
  "kind": "unresolved-call",
  "detail": "rust refused 24 places that may reach the target (dispatch 10, name in a macro that was not read 1, function passed on as a value 13) at step 3, sources({\"kind\":\"calls\"}): crates/report-render/src/html/contracts.rs:110:48 t.truthy (dispatch), crates/report-render/src/html/contracts/ports.rs:46:50 t.truthy (dispatch), crates/report-render/src/picture/ports.rs:111:24 tag.truthy (dispatch), crates/report-render/src/picture/ports.rs:149:16 out.truthy (dispatch), crates/report-render/src/picture/ports.rs:150:16 into.truthy (dispatch), and 19 more; the count is only a lower bound",
  "location": {
    "file": "crates/report-render/src/html/contracts.rs",
    "line": 110,
    "column": 48
  }
}
```

The second says "98 other calls named `truthy` go elsewhere", with the first five places; most reach the plain function `truthy` in `js_raw.rs`.

Every listed caller is settled by written types. The 24 places may be callers too: the engine could not tell the type of `t`, or the function is passed on and called elsewhere. The answer also names its `basis`: "from types and names written in the captured source; not from the compiler". It is no limit and blocks nothing.

**When the list is complete.** An answer has no limit only if the name leaves no doubt: no call of that name in the captured Rust files goes anywhere else, and a listed call could mean no second function and no standard method of that name. Then an empty list means "no callers" on that basis. A name given by `use … as …` counts too. Otherwise one more limit says what else has the name:

- "12 other calls named `send` go elsewhere, judging by the types written in the source: src/link.rs:40 (Link.send in src/link.rs), … If such a type was read wrongly, a caller is missing here."
- "`take` is also the name of a method of standard types. …" when every call of the name is listed, but one could belong there.

The listed callers stay the same either way. The number of files that use a Rust export (`usingFiles`) follows the name in the same way, see section 5.

The basis leaves out:

- code that a derive, an attribute or a macro that glues names (`paste!`) generates, and what a build script writes;
- doc tests, names that only the linker connects, and two spellings of one Unicode name;
- configuration (`cfg`) that changes a function's parameters;
- constants named only inside a format string (`"{LIMIT}"`) or in a shorthand pattern (`Status { code }`);
- a variant that a module further inside reaches through a private `use Enum::*` of the module around it;
- a method of a standard type other than text, numbers, slices, `Vec`, `Option` and `Result` that arch-engine does not know, or one that only nightly Rust has: a trait of the repository with the same method name gets the call.

Relation kinds and limit reasons behind such answers:

- `via: trait` on a `calls` relation: the call names the trait's method, not one implementation. When you ask for an implementation, these calls are reported as a limit. Each is counted, and the first places are named.
- `overrides`: an implementation points at the trait method it implements. Asking for a trait method reports calls that reach an implementation directly among the calls of the same name that go elsewhere. When the trait comes from outside the repository (`PartialEq::eq`), the limit says the language may call the method with no call in the text, and names the construct where known: `==` for `PartialEq::eq`, `{}` for `Display::fmt`, `for` loops for `Iterator::next`.
- `unread-macro`: a name inside a macro body that the engine did not read. It counts as a place that may reach the function, once per location.
- `calledFromOutside` on a function names the attribute that exports it from Rust: `wasm_bindgen` (also on its `impl`, for `pub` methods), `no_mangle` or `export_name`. Its callers and its users get a limit, "may be called from outside Rust", because JavaScript or C calls are not listed.
- `value`: a function passed on as a value, such as `map(clamp)`. It may be called where it is passed.
- `candidates`: an open call lists the functions it may reach. It counts for an asked function only when that function's id is in the list; an empty list means no function of the repository.

Every limit here is an `unresolved-call` limit, so it keeps the answer from being certified.

## 9. Ask again without reading the code twice

Ask the same question again with the same content, build and plan. The second answer is read from a saved copy, so it takes much less time. The reply says which one you got:

```js
const first = await run({ repo, head }, questions);
const second = await run({ repo, head }, questions);
first.reading; // "new": the code was read now
second.reading; // "stored": the answer came from the saved copy
```

- `reading` stands beside each reply. `arch-engine query` prints it beside a single result. A plan that keeps no saved code (`inventory`, or Rust files only) leaves it out.
- A saved copy is used only when everything that changes the answer is the same: the content of the state, the engine build, the project, the plan and the values asked for. An edit in `:working` or `:staged` gives `new`.
- A saved file that is cut short or damaged is ignored, and the code is read again. Two processes that ask at the same time share one read: one reads, the other waits and uses the saved copy.
- Saved copies are in `$XDG_CACHE_HOME/arch-engine`, or in `~/.cache/arch-engine` when that variable is not set. Each engine build has its own folder.
- Saved readings take at most 2 GB, and the vectors of section 10 at most 256 MB. When a limit is reached, the file used longest ago goes first. `ARCH_ENGINE_CACHE_MB` changes the limit of the readings, in megabytes. It doesn't change the limit of the vectors. `0` switches both off.
- To free the space, delete the folders `readings` and `vectors` there. The model is in `models`.

## 10. Find code by meaning or by words

`near` ranks the rows of a query by how close their text is to your words. It is never the first step. It ranks any rows with text: declarations, modules, documents and commit titles.

```js
const {
  results: [byMeaning, byWords],
} = await run({ repo, head }, [
  {
    id: "meaning",
    query: query()
      .files("src/**/*.ts")
      .declarations()
      .near({ text: "crop a box proportionally", by: "meaning" })
      .limit(5),
  },
  {
    id: "words",
    query: query()
      .files("src/**/*.ts")
      .declarations()
      .near({ text: "crop a box proportionally", by: "words" })
      .limit(5),
  },
]);
```

The two rankings come back as two lists. Read them side by side; they are not merged.

- Each ranked item has the dotted keys `near.score`, `near.line` and `near.by` inside `attrs`. `near.by` says what was really used: `"meaning"` or `"words"`.
- Items that could not be ranked come last, in their input order, and are listed in `unmeasured`.
- `by: "words"` never loads the model. `by: "meaning"` is the default.
- The model is not in the package. Run `arch-engine model get` once per machine. It is the only command that uses the network, and it sends no project data. Without the model, meaning falls back to words, and a limit names the command. A program built on the crates without their feature `meaning` ranks by words only, and its limit names `arch-engine`.
- Vectors are saved per function. When only a few are missing, the call computes them and saves them. When many are missing, the call ranks by words at once and a limit gives the count. The limit names two ways out: narrow the query, or add `wait: true`.
- `wait: true` computes every missing vector before it ranks, however long that takes. It saves as it goes, so a stopped run continues where it stopped. In our measurements, the first such ranking took:

| Functions | Processors | First ranking | Later question |
| --- | --- | --- | --- |
| ~7,400 | 24 | 9 min | 2.1 s |
| ~7,400 | 4 | 10 min (19 min busy) | 2.1 s |
| 9,218 | 24 | 763 s (~13 min) | 3 s |

- At most seven threads compute vectors, and they share one copy of the model. In the 7,400-function measurement the program used up to 1.9 GB with 24 processors and 1.8 GB with 4, for a project it had read before. Reading the project for the first time took up to 2.6 GB, with `near` or without. With little memory, ask with `by: "words"`, which needs no model.
- The model comes with a library that runs as part of the program. The checksums of the library, the model and the tokenizer are compared at each start. If one is wrong, near ranks by words and a limit names the file. That finds a damaged or replaced file. It doesn't protect against somebody who can write into the folder, because they can change the library's checksum too.

## 11. Python: tags, exports, coverage, tests and profiles

Python files take part in the same answers as TypeScript and Rust.

- **Tags.** A `# @topic scoring` comment directly above a function, method or class is a tag. A comment block at the top of a file, followed by a blank line, tags the file. Text in strings, docstrings and comments at the end of a line is not read as a tag.
- **Exports and users.** `export-index` lists Python functions and classes with `usingFiles`. It also lists the public variables of a module, without a count, and a limit says so. An import through an `__init__.py` counts. An import inside `if` or `try` cannot be judged. It is listed as open, so the count becomes a lower bound and a limit says so. The same goes for an import of another name of the function, such as `go` after `from core import score as go`, when that import can't be followed.
- **Callers.** Ask for the declaration, then its callers, as in section 8.

Coverage, tests and profiles each need their own input, and each comes only when asked:

```js
const {
  results: [coverage, tests, profile],
} = await run(
  {
    repo,
    head,
    pythonCoverage: { path: "/tmp/coverage.json", root: repo, revision: head },
    pythonProfile: { path: "/tmp/profile.txt", root: repo, revision: head },
  },
  [
    { id: "coverage", query: query().extensions({ kind: "python-coverage-by-function" }) },
    { id: "tests", query: query().extensions({ kind: "python-tests-by-function" }) },
    { id: "profile", query: query().extensions({ kind: "python-profile-by-function" }) },
  ],
);
```

- **`python-coverage-by-function`** reads the JSON report of coverage.py, written by `coverage json -o FILE`, format 3. Each function gets `coveredLines` and `missingLines`. A function with every line missing has `coveredLines: 0`. A function without line data gets no value and a limit. Another format number gives a limit and no rows. The reader was built from the documented format of that report and has not been tried on a report from a real run.
- A function name that matches more than one function, a file that was not captured, and a path outside the root give a limit and no row.
- **`python-tests-by-function`** gives the tests that ran a function, in `tests`, and their number, in `testCount`. The coverage run must record test contexts. For pytest-cov that is `--cov-context=test`. Contexts that name no test are counted, and one limit gives the count. A function with records of the setup or teardown of tests, such as fixtures, and none that names a test gets no row, and one limit gives the number of such functions.
- **`python-profile-by-function`** reads py-spy output, either `--format raw` or `--format speedscope`. Each sample belongs to its innermost frame. Lines without a sample count are left out of every number, and a limit says how many there are. A sample that ends in native code or in a library belongs to no function here. The row gives `samples`, `totalSamples` (all samples of the profile) and `unattributedSamples` (those that belong to no function here). The answer gives counts of samples, never times. This reader, too, has not been tried on output from a real run.

## 12. Git history per landing

A landing is a first-parent commit. Neither row is made unless asked:

```js
const {
  results: [commits, paths],
} = await run(
  { repo, head, base, historyLimit: 200, maxCommitFiles: 50 },
  [
    { id: "commits", query: query().extensions({ kind: "git-commit-files" }) },
    { id: "paths", query: query().extensions({ kind: "git-path-change" }) },
  ],
);
```

- **`git-commit-files`** has one row per landing. Its name is the SHA of the commit. It gives `firstParent`, `touched` (the files the landing changed), `maxCommitFiles`, `pairExcluded` and `historyMode`. `reason` is present only when the landing is excluded. It joins to `git-commit` rows by the commit.
- **`git-path-change`** has one row per changed path and landing. It gives `sha`, `firstParent`, `oldPath`, `newPath`, `status` (`A`, `D`, `R` or `M`), `headPath` (only if the path is known at `head` today), `added` and `deleted` (absent for binary files), `touched`, `maxCommitFiles`, `pairExcluded`, `reason` and `historyMode`. It has no `joinKey`. It has a place only when today's file is known, so `attach` by file works for those rows only. Paths without a file today share one limit.
- Renames are detected. Copies are not, so a copied file appears as added.
- A file that is gone, ambiguous or outside the captured code has no place, and a gap names it. It never takes the place of a new file with the old name.
- The limit is the one the file pairs use. A landing with exactly `maxCommitFiles` files is still included in the pairs. One more file excludes it.

## 13. Files named by a build

A build lists the files it compiled. The Rust compiler writes these lists as `.d` files. Give one name for each build:

```js
const {
  results: [where],
} = await run(
  {
    repo,
    head,
    builds: [
      {
        name: "web",
        files: ["/work/target-web/release/app.d"],
        root: "/work/repo-at-build",
        folder: "crates/app",
        revision: head,
      },
      {
        name: "sim",
        files: ["/work/target-sim/debug/app.d", "/work/target-sim/debug/lib.d"],
        root: "/work/repo-at-build",
        folder: "crates/app",
        revision: head,
      },
    ],
  },
  [{ id: "where", query: query().extensions({ kind: "build-by-file" }) }],
);
```

`root` is the absolute path of the repository during that build. `folder` is the Cargo folder below `root`, when the list writes paths relative to it; otherwise leave it out.

Each file of the commit in a list has one row, also one that isn't read as code, such as an image. The row has one boolean for each build name, and `buildCount`, the number of builds that list the file. For example `"web": true, "sim": false, "buildCount": 1`.

- `false` means "not in that list", and nothing more. Code can still be switched off inside a listed file, for example by `#[cfg]`.
- A file that no list names has no row. It is unmeasured, not false.
- A path outside the root or outside the commit gives one limit per build, with the number and three examples.
- A build whose list cannot be read has no field in any row. It is never shown as false.
- `revision` must be the captured commit. Another revision gives a limit, and none of that build's values.
- Build names must be unique and not empty, and must not be `joinKey` or `buildCount`. Any other name is refused when the request is read.

## 14. Rust paths written in full

A path written in the code, such as `crate::b::show()` or a field typed `lamp_core::bulb::Bulb`, without a `use`, gives a link. `links`, `imports`, `importedBy`, `reachable` and `cycles` count it, and so does the `linked` field of file pairs.

- Rows from such a path have `subkind: "path"`. There is one row for each file, path and target. Rows from `use` are unchanged.
- A path that is already linked by a `use` to the same file adds no row.
- A path that starts at `crate`, `self`, `super`, or at a crate of the repository, and leads nowhere, gives the limit `unresolved-use`, with the path. A path behind `#[cfg]` gets no such limit.
- Rust files do not list packages from outside the repository. Asking for them with `external: true` gives a limit that says so.
- Cycles: code that was already circular through written paths now appears in `cycles`. There are more cycle groups than before. A rule that forbids cycles can fail on code that did not change.

## 15. Empty answers that give no reason

An empty answer normally comes with a limit when something could not be read or asked. In these eleven cases it does not. A limit about something else, such as dependency types being off, may still be there.

| Question | Why it is empty |
|---|---|
| `declarations({kind})` with a kind of another language, or a typing error | a kind only some languages have |
| `where({attrs})` with a name that no row has | check the name against a row without `where` |
| `typeOnly: true` on Rust, Python or WGSL | only TypeScript has such imports |
| `sites({kind: "call", target})` on a Rust method that is called through a trait | `sources({kind: "calls"})` names this gap |
| `text(…)` on rows without a name, signature or comment | those rows are not searched |
| `sites({kind: "import"})` where a project has TypeScript and Rust | Rust calls them `use` |
| `re-exports` on Python or WGSL | their readers give none |
| `extension-link` without its data, or with an unknown `role` | check the role and the input |
| `extensions` of a table with a wrong `name` | check the table name |
| any question on a repository without readable code | unread folders are not named |
| `sites({kind: "literal", target})` | a literal has no target |
