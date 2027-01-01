# arch-engine reference

The [README](../README.md) covers what arch-engine is and a first query. This page covers every entrypoint, option and limit.

## Entrypoints

Each subpath selects its ESM or CommonJS runtime through `exports`; both formats use the same public declaration contract, so types such as `FactKey` remain assignable across `import` and `require` consumers. The package type fixtures check both resolution modes under NodeNext. Build the package before running `test/package.test.mjs`, which exercises the generated `dist` entrypoints.

| Import | Responsibility |
| --- | --- |
| `arch-engine/core` | Finding types, fact collection and rule execution |
| `arch-engine/compat` | Earlier collector imports, re-exported for migration |
| `arch-engine/engine` | Snapshot query engine, provider factories, language registry and tree-sitter layer |
| `arch-engine/gate` | Scoped rules, the runner that owns a gate's composition, the shared baseline and the rule census |
| `arch-engine/querying` | Fact keys/catalog, codebase model, graph and neutral query factories |
| `arch-engine/reporting` | Finding formatting |
| `arch-engine/rust` | Rust source facts read through a caller-supplied tree-sitter parser |
| `arch-engine/rules` | Opt-in file-lines and hierarchy rules, plus the Rust rule runner |
| `arch-engine/snapshot` | Captured input: `Snapshot`, its read-only `SnapshotFileSystem`, `captureDirectory`, `captureGit` and the optional `installedDependencyTypes` view |
| `arch-engine/testing` | Synchronous temporary typed fixtures, with fixture `node_modules` served through the dependency view, cleaned up in `finally` |
| `arch-engine/wgsl` | WGSL facts from the bundled Naga IR parser |

```ts
import { runArchitecture } from "arch-engine/core";
import { sourceTreeQuery } from "arch-engine/querying";

const findings = runArchitecture(process.cwd(), {
  tsConfigFilePath: "tsconfig.json",
  sourceGlobs: ["src/**/*.ts"],
  sourceRoots: ["src"],
  layers: [{ name: "source", path: "src" }],
  moduleKind: () => "production",
  queries: [sourceTreeQuery],
  rules: [(model) => []], // Supply this project's rules over model facts.
});
```

## Captured input

Every provider reads one snapshot of one revision: root-relative path to text, existing directories (including empty ones), followed in-root file symlinks (`links`), and an inventory (`uncaptured`) of what exists but was not read: unselected files, files over the size limits, unfollowed symlinks, `.git`/`node_modules` exclusions and nested repositories or worktrees. Nested repositories are completeness limits; the root `.git` and `node_modules` exclusions are by design. A custom `capture` predicate passed to `captureDirectory` or `captureGit` always composes with `defaultExcluded` (binary asset extensions such as `.png`, `.wasm`, `.bin`), so binary assets stay `not-selected` and never consume the text budget or fail `strict` mode. `runArchitecture` and `collectArchitectureFacts` take a directory path (captured read-only once: the config's source globs and the project manifests are budgeted first, then TypeScript, JavaScript and JSON files that resolution may read, then files a `FactQuery.captures` asked for; `captureLimits` sets the byte budgets), a `Snapshot`, or a `SnapshotFileSystem`. `captureGit(repository, revision)` reads Git objects with no checkout. Analysis then makes no file-system call, so a file created after capture is never seen.

Choosing ESM or CommonJS changes package loading, not analysis input: both entrypoints operate on the supplied or captured snapshot. Analysis does not execute files from the analyzed project.

`node_modules` is served only by an optional dependency view: `dependencyTypes: "installed"` in the config, or `new SnapshotFileSystem(snapshot, installedDependencyTypes())`. Without it external types resolve to nothing, and symbol-relation or heritage facts about installed packages differ. `model.provenance` records the snapshot (label, revision, source, fingerprint), the dependency mode that ran and the limits the capture recorded, including source files omitted because they were not selected.

Rules, paths, roles, exclusions, thresholds, severity, accepted debt and CLI/report effects belong to the consumer. A rule receives `CodebaseModel` and returns findings. A query receives `QueryContext` and returns observations under a unique `FactKey`; register it explicitly in `queries`. Read its results with `model.facts.read(query.key)`. There is no default rule set or plugin registry.

`repositoryFiles(files)` lists paths from a `SnapshotFileSystem`; it never reads a live directory. For a directory-backed run, `captureDirectoryFileSystem(path, label, options)` captures once and returns that read-only query view. `createRepositoryFileQuery` collects metrics from the same snapshot model.

Typed runs include the exported `sourceTreeQuery` singleton and declare a root-relative tsconfig. Each run opens a fresh TypeScript session for the selected files and applies explicit `compilerOptions` overrides. `excludedDirectories` prunes relative directory paths during typed glob discovery. Source globs support `*`, `**`, `?` and comma-separated brace choices. Existing consumer configuration, including its compiler options and selected population, remains authoritative.

Tree-only runs omit `sourceTreeQuery`, use repository query factories and need no TypeScript Project or tsconfig. `requireQuerySession(context)` rejects compiler access in such a run. Repository queries accept `excludeDirectory`; the default prunes Git and node_modules directories. Traversal includes regular files and safe in-root file symlinks, and never follows directory symlinks. File metrics count Unicode code points and newline-delimited lines, including a final unterminated line.

Invalid configuration, duplicate query keys and inaccessible files throw. Ordinary findings are returned without an exit decision. Valid unresolved external heritage remains a fact with `resolved: false`. JavaScript outside the compiler program still contributes syntax facts; non-literal scalar values remain unknown rather than forcing different compiler options.

The collector observes CommonJS edges, normalized object keys, scalar values and frozen object maps. `collectCommonJs` defaults to true; setting it to false omits require/import-equals relations while retaining all ESM collection and failures.

Unresolved local targets and nonliteral module specifiers are recorded by default in `model.facts.read(sourceTreeFactsKey)[0]?.unresolvedImports`. Each record contains the root-relative `filePath`, the `specifier` (literal value or expression text, empty for an argument-less `import()`), a one-based `line` and the relation `kind`. The graph contains resolved edges only. Set `compat: { strict: true }` for the legacy behavior: the first unresolved target throws, and recorded budget omissions throw. Files marked intentionally unselected do not make the run fail. Missing input files and other analysis errors still throw. A malformed root `package.json` is recorded in the source-tree `inputErrors` by default; under `strict` it throws a `SyntaxError` with `kind: "parse-error"`, `filePath` and a message `parseDiagnostic` can read.

Module relations cover import/re-export declarations, literal dynamic imports, bare `require` calls and external import-equals declarations. A local binding normally shadows `require`. A variable named `require` initialized directly by Node’s `createRequire` imported from `module` or `node:module` still contributes loader edges. Resolution uses the importing file as its base. Bare external specifiers are retained as syntactic package relations with their written specifier and source location; query their package endpoints with `imports({ external: true })` and their individual sites with `sites({ kind: "import" })`. This records the package name and import site, not an installed version or a resolved package API. Default import queries continue to return resolved internal modules. Set `includeTypeImportEdges: true` to include TypeScript `import("…")` and `typeof import("…")` as type-only `type-import` edges. `typeOnly` records explicit type-only syntax, including `import type X = require(...)`; it does not predict unused-import elision. Targets follow TypeScript's per-usage import/require resolution mode, including conditional exports, package `#imports` and type-import resolution attributes. Resource query/fragment suffixes retain their existing resolution behavior.

By default module edges stay within the selected population. Set `includeOutOfScopeEdges: true` to retain edges to unselected repository-local source files and `includeResourceEdges: true` to retain edges to resolved repository-local resources with kind `resource`. Both options mark unselected endpoints with `outOfScope: true`. Paths are relative to the query root. These targets are graph endpoints. The query does not add them to `model.files` or scan them for outgoing edges. Resolution outside the root and unselected `node_modules` targets remain outside these facts.

Set `includeNestedDeclarations: true` to include nested class and function declarations and class and function expressions in declaration and class facts. The default population is top-level. A nested fact retains its simple `name` and adds a `qualifiedName` built from enclosing scopes. Anonymous scopes include a one-based source location. The unified query engine enables nested declarations and explicit type-import edges; legacy collection defaults remain unchanged. Set `includeHeritageKinds: true` to include `implements` clauses and label each heritage fact `kind: "extends"` or `kind: "implements"`. Unresolved clauses retain their text. Set `includeDeclarationSignatures: true` to include source spelling for declaration signatures. Class and function signatures contain their headers. Variable signatures omit initializers. The query does not infer types for signatures.

Set `includeSymbolRelations: true` to read `model.facts.read(sourceTreeFactsKey)[0]?.symbolRelations`. The collector records calls, constructions, identifier and member references, JSX opening tags, and type references. Each site uses the nearest enclosing entry in `tree.declarations`. The opt-in adds a `<module>` declaration for each selected file and named members of collected classes, interfaces and enums. Module statements and unnamed callbacks inherit that file's declaration or their nearest enclosing declaration. Local bindings can be targets. Each observation includes its file path and one-based line and column. Targets can come from compiler-loaded files outside the selected population. External targets carry `external: true` and use package-qualified paths. Unresolved sites carry `targetText` with the operand text. The relations describe static compiler resolution. The TypeScript engine exposes non-intrinsic JSX component tags as `site:jsx` and their resolved edges as `relation:jsx`.

TypeScript also exposes `site:literal` for string or no-substitution template literals passed directly to a call or constructor, or used as a direct property initializer in an object-literal argument. Its `attrs` carry the enclosing call or construct site ID (`call`), callee text, zero-based argument index, and `property` when present. A literal that may not be the run-time value is omitted: any argument from the first spread argument on, and a property followed in the same object by a spread, a computed key or the same property name. Wrapped-payload tracing and Rust serde/enum dispatch are outside the current site scope.

For tuple results, `createValueFlowQuery` accepts zero-based string member positions such as `["0", "1"]` for `const [value, setter] = useState()`. Positions survive elisions and local aliases. The query follows direct identifier bindings. Rest and nested patterns are outside tuple tracing.

Local `require` bindings affect only their scope; no-op `var require` redeclarations retain Node's CommonJS wrapper loader. The checker supplies bindings for program-owned sources; selected JavaScript outside that program uses lexical binding analysis without changing compiler inputs/options. Ambiguous non-strict Annex B bindings, conditional function declarations named `require`, and calls within a `with` body fail explicitly; established strict block bindings remain supported. Aliased loaders and runtime reassignment/evaluation are outside this static binding contract.

### TypeScript query extensions

The `arch-engine/querying` contract exports `queryingContractVersion` with value `2`. In a typed `FactQuery`, replace `requireQueryProject(context)` with `requireQuerySession(context)`. Use the session’s `sourceFor` and `ast` guards to inspect selected sources. In a TypeScript provider extension, `context.typescript.session` is that same session. It replaces the former `compiler` field. See the [extension example](../skills/arch-engine-query/SKILL.md#4-write-a-provider-extension-instead-of-readfile--string-search).

The synchronous session lasts only for collection. Return data such as declaration identities, positions, and strings. Keep nodes, symbols, types and signatures inside the query. `positionOf` reports zero-based UTF-16 offsets with an exclusive end, plus one-based lines and columns. `resolutionOf` accepts the original module literal and returns the final module decision, including unknowns. Batch `symbols`, `aliases`, `roots`, `shorthands`, `resolvedSignatures`, `declarationSignatures`, `types`, `formatTypes`, `formatSignatures`, `diagnostics` and `assignable` requests. Results follow input order, including duplicates. Pass declaration nodes to `formatSignatures` and source files to `diagnostics`.

`createPackageSurfaceQuery` and `packageSurfaceExtension` expose package entry and declaration facts there. Entry resolution remains in the engine's `state` and `incomplete` vocabulary; `typesVersions` pattern keys are retained as `./<pattern>` subpaths, and declarations reached through dependencies carry `external: true` on exposed relations. No deep package imports are supported.

#### Migrate a project-based extension

The session contract stays at version 2. Removing the project adapters breaks source compatibility for callers of `legacyQueryContext`, `legacyTypeScriptCollection`, `loadQueryProject`, `registerQuerySources` and `snapshotFileSystemHost`. Register `sourceTreeQuery` alongside your query in `collectArchitectureFacts`. Set overrides on `ArchitectureConfig.compilerOptions` before collection, for example `{ allowJs: true, checkJs: false }`. The engine applies those options to the captured configuration for the whole session.

Replace the project's import walk with a traversal of the session's sources. Use each original literal with its consumer path and the same snapshot. The session supplies the compiler settings and package classification.

```ts
import {
  printNode, requireQuerySession, resolveConsumerTarget, type FactQuery,
} from "arch-engine/querying";

type ImportRow = { text: string; target: string | undefined };
const imports: FactQuery<ImportRow> = {
  key: { id: "import-text" },
  collect(context) {
    const session = requireQuerySession(context);
    const { ast } = session;
    const rows: ImportRow[] = [];
    for (const { filePath: consumer } of context.sourceModules) {
      const source = session.sourceFor(consumer);
      if (!source) throw new Error(`Missing checked source: ${consumer}`);
      for (const node of source.statements) {
        if (!ast.isImportDeclaration(node)) continue;
        const specifier = node.moduleSpecifier;
        if (!ast.isStringLiteralLikeNode(specifier)) throw new Error("Expected a literal import");
        rows.push({
          text: printNode(session, node),
          target: resolveConsumerTarget({ session, consumer, files: context.files, specifier }),
        });
      }
    }
    return rows;
  },
};
```

This query requires checked sources. Select JavaScript with `allowJs` enabled if the query must inspect it. Use `session.resolutionOf(specifier)` to retain unresolved states as evidence. For a separate inventory, `declaredPackageNames(context.files)` reads the root manifest's dependencies, devDependencies, peerDependencies and optionalDependencies. An absent manifest yields an empty set. Malformed JSON throws.

To combine a graph with live type checks, call `withTypeScriptScope(files, { tsconfig: "tsconfig.json" }, scope => …)` from `arch-engine/engine`. Pass `scope.provider` to `openEngine` with the same `files` object, then call `scope.query()` when a proof needs compiler access. A graph cache hit can skip compilation entirely. Return plain evidence before the synchronous callback ends.

`resolveConsumerTarget` returns a canonical absolute path without registering a module, adding an edge or depending on another query's facts. It tries the literal first, then strips resource query or fragment suffixes while preserving a leading `#`. Missing literals and unresolved internal imports throw. This includes relative paths, package-private imports and matching path patterns. A catch-all `*` mapping allows unresolved builtins and declared dependencies, including subpaths. Unmapped bare externals can return `undefined` even when undeclared.

Resource fallback checks captured relative paths and path-map targets without extension search. With `paths` but no `baseUrl`, TypeScript and resource resolution use the directory of the tsconfig that declared the mappings. Mappings without a declaring config use the query root.

## Rust sources

`/rust` reads Rust from tree-sitter syntax trees; the engine and the rules stay TypeScript. Register `createRustSourceTreeQuery(parser)` in place of `sourceTreeQuery` (a run has one `source-tree` query, so TypeScript and Rust trees need separate runs). No tsconfig is needed: the globs select `.rs` files, and each must be reachable by `mod` from a crate root (`src/lib.rs`, `src/main.rs`, `src/bin/*`, and the files directly in a package-level `tests`, `benches` or `examples`). In the unified engine, malformed files, unresolved module declarations and unreachable files receive file-scoped `parse-error` limits while facts from other files remain available; the direct source-tree query still throws for unresolved module trees unless given a limit callback. The Rust grammar is bundled; callers initialize optional peer `web-tree-sitter`, load `rustParserWasmPath()` from `arch-engine/rust`, and pass their parser because the engine runs synchronously. The engine's `rust({ parser, parserKey?, moduleKinds?, globs?, excludedDirectories? })` factory refines default `"production"` module kinds from Cargo target kinds and `#[cfg(test)]` reachability (`"test"`, `"example"`), and applies optional `moduleKinds` (`{ glob, kind }`) rules; it also reads captured Cargo manifests when the optional `toml-eslint-parser` peer is installed; without it, Rust source facts remain available and crate filters, `packages({ kind: "crate" })`, `extensions({ kind: "cargo-lint" })` or `dependencies()` return a `not-collected` limit:

```ts
import { Language, Parser } from "web-tree-sitter";
import { collectArchitectureFacts } from "arch-engine/core";
import { createRustSourceTreeQuery, createRustSyntaxQuery, rustParserWasmPath } from "arch-engine/rust";

await Parser.init();
const parser = new Parser();
parser.setLanguage(await Language.load(rustParserWasmPath()));
const model = collectArchitectureFacts(process.cwd(), {
  layers: [{ name: "source", path: "src" }], moduleKind: (file) => (file.startsWith("tests/") ? "test" : "production"),
  queries: [createRustSourceTreeQuery(parser), createRustSyntaxQuery(parser)],
  rules: [(model) => []], sourceGlobs: ["src/**/*.rs", "tests/**/*.rs"], sourceRoots: ["."],
});
```

`source-tree` facts: modules (`isCrateRoot`, `crateRootKind`, `allReachableViaCfgTest`, `passThrough`, `impureBarrelLine`, `declaresModules`) with declarations (`exported` is true for `pub` declarations outside impl blocks. Members of an impl have `exported: false`. The unified engine exposes each declaration's syntactic `visibility`, along with `hasDoc`/`docHidden` and `inCfgTest`; `struct` and `union` read as `class`, `trait` as `interface`, `impl` as `implementation`, external/inline `mod` as `namespace` with `inline` and `targetFile`, `const`/`static` as `variable` with `itemKind`, `typeText`, and initializer metadata), directories, and `use` edges between module files (`pub` and `pub(crate)` `use` are `re-export`; a path naming an item resolves to the module that holds it). Captured Cargo manifests add primary-workspace crate package entities (`hasLints`, `lintsInherited`), `[workspace.lints]` and `[lints]` as `extension:cargo-lint` entities (`scope`, `tool`, `lint`, `level`, `inherited`, optional `priority`), and internal path dependency relations, plus own-crate and cross-crate `use` resolution; `files({ crate: "render" })` selects modules by crate, `packages({ kind: "crate" })` selects crates, `extensions({ kind: "cargo-lint" })` selects Cargo lints, and `dependencies()` follows crate dependencies. The provider also records Cargo dependencies by kind, target platform and optional feature. Classes, inheritance, exports and object maps are empty. `rust-syntax` facts (`rustSyntaxFactsKey`) list every string literal with its text, `inMacro` and `inTestCode`, and every `#[cfg(test)]` module with `inline` true for `mod tests { … }`; a rule decides which literals are SQL. `inTestCode` and `site:test-module` follow positive `cfg(test)` (including `all`/`any`), `#[test]` and `#[*::test]`. Positive `cfg(test)` attributes (`#[cfg(test)]`, `#![cfg(test)]`, `#[cfg(all/any(..., test, ...))]`, excluding plain `#[test]` and `cfg(not(test))`) drive `inCfgTest`; other `cfg` conditions are not evaluated, so every alternative loads, and `#[path]` is followed on both `mod x;` and inline `mod x { ... }` blocks relative to the declaring file or inline module directory.

In the unified engine, recovered Rust syntax errors, unresolved `mod x;` declarations, and population files no crate root reaches (including modules declared inside macros) produce file-scoped `parse-error` limits while facts from other files are retained. Unresolved or unparsed `use` paths produce `unresolved-use` limits while retaining traversable `site:use` sites (`targetPath`, `inCfgTest`, `resolution`, `resolved`, and `.imports()` / `.targets({ kind: "imports" })` traversal for resolved local/unverified leaves). `super` above a crate root remains a provider error, and direct `createRustSourceTreeQuery` without limit callbacks still throws on unresolved `mod` trees or unreachable files. Cargo manifests are captured with the Rust snapshot; without optional `toml-eslint-parser` or when manifests/workspace lints are uncaptured, source facts remain available and crate/dependency/`cargo-lint` queries carry a `not-collected` limit. Rust architecture facts include module line metrics (`lineCount`, `prodLineCount` excluding pure comments and test items, `prodCodeLineCount`, `hasUseAfterItem`, `firstUseAfterItemLine`, with rule numeric comparisons over `prodLineCount` performed by consumers over `.all()`), `hasDoc`/`docHidden` (Rust entities use `attrs.hasDoc` while TypeScript `package-surface` `exposes` relations carry `attrs.documented`), enum `variant` and struct/variant `field` `member` entities (`memberKind`), recursive `site:initializer` trees on `const`/`static` items (stopping at call, macro, and block leaves), each parsed call site's normalized callee text and `writtenOperand`, and written syntactic `site:type-reference` paths (`typeContext`, `writtenType`, `isTypeParameter`, `inCfgTest`). The `SiteKind` selectors `unsafe`, `lint-attribute` (`allow`, `expect`, `deny`, `forbid`, `warn`, exposing scalar attrs plus `lintNames` and `attributeSpan`, which `where()` rejects as non-scalar), and `ignored-test` expose unsafe constructs, lint attrs/reasons, and ignored tests/reasons. Inline modules retain their scope and declaration ownership. The engine does not resolve Rust type targets (`relation:type-references` stays `not-collected`), so target-filtered type-reference queries report `not-collected` while syntactic text queries answer over captured parsed files. Resolution is syntactic: `rustc` and `clippy` remain the authority on semantic resolution.

Rust providers accept `rawProdLineCount`, `inlineUsePaths`, and `attributeAnchoredSpans`, all defaulting to `false`. The first two add opt-in fact families that report `not-collected` when queried while disabled. The raw line metric includes comments and blank lines and excludes the spans of top-level `#[cfg(test)] mod` items. `inlineUsePaths` adds an `inlinePath: true` `site:use` view for qualified paths in Rust source. When enabled, Rust queries for use sites report a `not-collected` limit if the optional Cargo parser is unavailable. Both the general use view and the `inlinePath` filter depend on Cargo for crate and dependency names in inline paths. `attributeAnchoredSpans` moves declaration, unsafe-site, declared-module, and first-impure-item starts to the earliest attached outer attribute or doc comment while keeping keyword-based entity IDs and containment; inner attributes and ordinary comments do not move spans. `packages({ kind: "external" })` includes both TypeScript external imports and Rust Cargo dependencies, and `dependencies({ external: true })` selects external Cargo dependencies from a crate. The default `dependencies()` follows workspace dependencies.

The raw `RustArchitectureDeclaration.modulePath` is an in-file inline-module suffix; normalized Rust module and declaration entities expose the full crate-relative `attrs.modulePath`. Block-scoped modules and declarations beneath them have no normalized module path.

The `arch-engine/rust` subpath exports `collectRustCrateTree(files, inventory, parser)`, an input-based collector that analyzes the supplied Rust and Cargo text and inventory without capturing project files. It discovers crates in multiple workspaces and standalone packages, their targets and dependencies, and modules and `use` edges; inline and `#[path]` modules are followed, cfg conditions are recorded but not evaluated, and `use` paths resolve to a fixpoint across re-export chains. Crate IDs use the package name unless names collide, when the root-relative directory compounds the ID (for example, `foo@a`). Cargo manifest facts require the optional `toml-eslint-parser` peer; unavailable or uncaptured manifests are reported as limits.

When comparing two snapshots, pass the same `cachedRustParser(parser, false)` from `arch-engine/rust` to both `collectRustCrateTree` calls. The wrapper reuses trees by source text and preserves null parse results. Call its `dispose()` in a `finally` block after both collections to free the trees.

The Rust provider also resolves bare and qualified function and macro calls through the collected crate, module, and `use` graph. Method calls and calls through expressions remain unresolved with reason `dispatch`; a `calleeName` on Rust method-dispatch relations lets a name-filtered query rule out differently named methods. Parenthesized field calls and other expression calls remain unknown. Target-filtered call queries, reverse caller queries, and target traversal add a blocking `unresolved-call` limit for refused sites that may reach the requested target.

## Tree-sitter sources (Python, Go, Ruby)

`arch-engine/engine` exports the canonical `LANGUAGE_REGISTRY` (`getLanguage`, `languageForPath`, `allSourceExtensions`, `treeSitterLanguageEntries`, `knownLanguageIds`) and the shared table-driven tree-sitter layer (`getTreeSitterTable`, `grammarWasmPath`, `loadTreeSitterLanguage`, `createTreeSitterProvider`, `TREE_SITTER_TABLES`, `treeSitterFactsKey`).

`LANGUAGE_REGISTRY` tracks seven active collectors (`typescript`, `rust`, `wgsl`, `yaml`, and the tree-sitter languages `python`, `go`, `ruby`) plus eighteen listed source languages without installed grammars (`collector: "none"` such as C, C++, C#, Java, Kotlin, Swift, PHP, Shell, SQL, Lua, Elixir, Zig, Scala, Dart, Haskell, OCaml, Perl, and R). Host adapters iterate `LANGUAGE_REGISTRY` over captured and uncaptured snapshot paths and register `unavailable(lang.id, reason)` for listed languages without a grammar or failed parsers so queries over those files return `not-collected` rather than zero.

Python (`.py`), Go (`.go`), and Ruby (`.rb`) share one self-contained query engine backed by vendored WebAssembly grammars (`tree-sitter-python.wasm`, `tree-sitter-go.wasm`, `tree-sitter-ruby.wasm`) and `web-tree-sitter`. Each table emits `module`, `declaration`, `member`, `site` (`call`, `import`, `literal`), `contains` relations, and file-scoped `parse-error` limits when syntax recovery occurs. Missing or incompatible grammars raise `ProviderUnavailable` and record `not-collected`.

Python resolves imports and calls from captured module and lexical scopes, including package re-exports and namespace packages. When no folder from the importing file up to the repository root contains `__init__.py`, absolute imports also search the file's own folder. Relations resolved through that folder carry `attrs.rootKind: "script-folder"`. The graph keeps the import site as the source. File queries follow those edges between modules with `imports`, `importedBy`, and `reachable`. Unresolved local imports produce `unresolved-import` limits. Name-filtered caller queries exclude refused calls only when a reliable callee name rules out the requested target. Dynamic, conditional, reassigned and ambiguous calls can still block a count.

Go and Ruby report `not-collected` for import and call targets. Ruby sets `bareCallsAmbiguous: true` because bare no-argument calls parse as identifiers. Go receiver methods attach to a unique top-level type in any captured file with the same directory and declared package; missing or ambiguous receivers retain a scoped `not-collected` limit. Go qualified names use the repository-relative directory as a prefix, or the declared package name for files at the repository root. File queries still select declarations, members, and sites by their physical source file. Go variable declarations and short assignments inside functions are not collected. `declarations({exported})` is supported by Go (initial uppercase) and Python (public names without a leading underscore, narrowed by a static list or tuple `__all__`); Ruby exportedness remains `not-collected`.

## YAML sources

The YAML collector reads the first document. Additional documents produce a `not-collected` limit. Syntax errors in any document produce `parse-error`.

## WGSL sources

`/wgsl` exports `wgsl({ parser, globs, excludedDirectories, weslRoot, compose })`, `createNagaOnlyWgslParser`, and `createWeslResolver`. Default globs match `**/*.{wgsl,wesl}`. Shader extensions match regardless of case. Paths retain their original spelling. A `compose` rule selects `shaders` globs and supplies ordered `preamble` sources (`{ text }`, captured file paths, or `{ file, rustConst }`); optional `fallbackPreambles` and `siblingFallback` are tried only when earlier candidates fail. Composition reads captured text only, maps facts and Naga error spans to original UTF-8 byte offsets, and reports missing, uncaptured, or invalid configured inputs as `not-collected`. The CLI uses the bundled Naga 30.0.2 bridge and reports labelled forms as versioned structural IR (`canonicalKind: "naga-ir"`, `canonicalVersion: "30.0.2"`). Each Naga function fact includes `isTrivial`: true for an empty or emit-only body, a void return, a return of a literal/constant/override/zero/argument/global or projection/construction of those, or a call returned directly with only such arguments. The labelled form carries module-local handles. Use the separate form for cross-file comparison. It is selected by `helperEquivalenceVersion: "naga-30.0.2-v1"` and read from `helperEquivalenceForm`. It includes reachable module definitions, so changes in callees or referenced data change the form. Compare forms only within the same helper-equivalence version. A missing helper form retains its labelled IR and produces a scoped `not-collected` limit naming the helper and reason. Other valid forms remain available. Older bridges retain the labelled form and fail closed for the helper-equivalence family, including files with no functions. In a mixed collection, files without the version get a coverage limit. Located helper-equivalence limits also surface in the parent Naga IR family (`canonicalKind: "naga-ir"` without a version). For matched composition rules the provider recovers authored entry-point spans. Authored-call and syntax-canonical queries still report `not-collected` with the Naga-only parser. Parser failures expose rendered `error`, bare Naga `message`, and UTF-8 byte `errorSpans`. WGSL query limits expose the rendered diagnostic in `detail`, the bare diagnostic in `message`, and the shader path and any recovered author position in `location`. Regenerate the committed bridge with `pnpm run build:naga-bridge` after changing its Rust source.

For WESL modules, a comment-aware syntactic scanner extracts module-level `import` statements (`package::`, `super::`, `self::`, `{...}` groups, trailing `*` wildcard glob imports (`::*`), and optional `as` aliases) into `site:import` entities (`specifier`, `targetPath`, `resolution`, `resolved`, optional `targetFile`) and `imports` relations in both paired and Naga-only modes. `package::` roots resolve strictly from a captured `wesl.toml` (top-level `root`, defaulting to `./shaders` adjacent to `wesl.toml` when `root` is omitted) or explicit `options.weslRoot`; unconfigured roots, root escapes, bare external packages, malformed imports or manifests, and uncaptured targets or `wesl.toml` manifests fail closed with `unresolved-import`, `not-collected`, `uncaptured`, or `parse-error` limits.

The bundled bridge resolves WESL imports and inline references against captured shaders within the package root. Without a root, only relative references can link. It keeps all declarations in the main module. Imported code contributes to helper equivalence. Each module reports its own declarations at the original source spans. Compilation failures produce a `parse-error` with the compiler diagnostic and any known local source position. If Naga rejects the lowered shader, the diagnostic points to the matching authored token or its enclosing declaration when the token is ambiguous. Expanded calls have no authored spans, so `site:call` remains `not-collected`. Older bridges that cannot lower imports report incomplete IR coverage.

## Queries

`arch-engine/engine` answers questions about a snapshot with a list of steps: files or packages, then declarations or extension facts, then the relations between them. Every result is an `Entity` (package, module, declaration, member, site, extension or non-code file) with its place, provider and certainty, or the `Relation` between two.

```ts
const engine = openEngine(snapshot, { providers: [typescript({ tsconfig: "tsconfig.json" }), rust({ parser })] });
engine.query().files("src/audio/**").declarations({ kind: "function", name: "encodeSpectrum" })
  .sites({ kind: "call", target: { name: "beginRenderPass" } }).one();
```

- **Declaration kinds.** `declarations({kind: "function"})` matches function declarations only: `export const f = () => …` is a `variable`, and arrow functions nested in other code are not collected. Query those with `kind: "variable"` or through their sites.
- **Steps.** Narrowing: `files(glob | globs | {glob, kind, crate})`, `packages({kind, name, glob})` (manifest path glob), `declarations`, `extensions({kind, name})`, `members`, `sites`, `repositoryFiles(glob)` (non-code files; opens a query). Following: `targets`, `sources` (`kind: "jsx"` answers who renders a component: its render sites), `imports`, `importedBy`, `reachable` (transitive imports), `heritage`, `container`, `dependencies`. Cross-source recipes also support `join("head-file" | "declaration")`, `orderBy({attr, direction})` and `limit(nonnegativeInteger)`. A join requires unique matching keys on both sides; missing and duplicate keys are reported as limits while independent matches remain. Ordering requires finite numeric attributes and uses a stable location and ID tie-break. Filtering: `where({attrs})`, `where({modulePathPrefix})`, `provider(name)`. Rust file modules and declarations expose `attrs.modulePath` when the captured `mod` graph determines one (`crate` at a root); `modulePathPrefix` matches that path or a following `::` segment, so `crate::render` excludes `crate::renderer`. Ambiguous or incompletely collected paths produce a scoped `not-collected` limit. Block-scoped modules are outside the crate-relative namespace. `imports`, `importedBy` and `reachable` take `{typeOnly: false}` for runtime imports only.
- **Endings.** `.all()` returns the entities with the count after each step and every limit; `.one()` returns one entity or throws `QueryError` (`none`, `several`, `not-collected`, `invalid-step`); `.explain()` returns the counts and limits without failing; `.expect(n)` returns pass or fail with the same trace.
- **An empty step explains itself.** When a step's count drops to zero, the trace adds what that step finds without the narrowing before it ("0 in the 12 modules selected; 3 found elsewhere: a.ts:4, ...").
- **A missing fact is a limit, never a zero.** A family a provider did not collect returns a `not-collected` limit; `.one()` and `.expect()` cannot certify a result when a relevant `not-collected`, `uncaptured`, `parse-error` or `unresolved-call` limit remains. `declarations({exported})` reports `not-collected` for providers without exportedness facts; TypeScript, Rust, Go and Python record exportedness. Unresolved imports and uses are retained as limits, refused calls that may match a query are reported at query time, and omitted directories that could contain selected source remain incomplete.
- **Filters never shrink collection.** Providers collect their whole declared universe (TypeScript: `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs` and `.cjs`; Rust: every `.rs` file, so whole crates; Python, Go and Ruby: every `.py`, `.go` and `.rb` file; WGSL: every `.wgsl` and `.wesl` file; YAML: `.yaml` and `.yml`), and `files` only filters it. JavaScript projects need an `allowJs` tsconfig.
- **One step list everywhere.** `query.toJSON()` and `engine.fromJSON(json)` use the canonical form `{"v":1,"steps":[["files","src/**"],["declarations",{"kind":"function"}]]}`; the command and stored anchors use the same parser. `queryModel(model)` runs queries over the facts a rule already holds. `engine.facts(key)` returns raw facts from either a plain `FactQuery` or an `EngineExtension`; normalisers receive their raw facts and the base provider output, and may register explicit captured support sources before collection. Normalized extension entities use the separate `extensions()` query step and do not enter declaration results.
- **Cross-source evidence.** `captureGitHistory(repo, base, head)` records a bounded first-parent chain and pins its resolved base and head. `captureCpuProfile({profile, revision, sourceRoot?})` binds a user-supplied V8 profile to an explicitly asserted revision; `captureCpuProfile({manifest, revision?})` reads the supported capture-kit runtime manifest fields and uses its revision when present. The engine requires the manifest revision to match the attached source snapshot before attributing any samples. Capture adapters read local files and Git objects; providers consume only the inert attached evidence. `withCapturedEvidence(snapshot, {history?, profile?})` attaches that evidence without adding profile or map inputs to the repository inventory. Cache identity includes each attached evidence digest and the subject revision. For history, `extensions({kind:"git-history-by-file"})` emits candidates; `join("head-file")` adds their captured HEAD module and inventory facts, and `churn`, `addedLines`, `deletedLines` and `introducedAt`. For profiles, `extensions({kind:"cpu-profile-by-function"})` aggregates sampled `selfUs` and `totalUs` by canonical callable ID; `join("declaration")` adds the matching declaration facts. Attribution covers collected named TypeScript/JavaScript function declarations and named function expressions. Unsupported Rust, WASM and other profile frames, missing evidence, unknown binary churn, ambiguous keys and absent join partners produce `not-collected` limits rather than zero values.
- **Inspection.** `.inspect()` evaluates the same query once and returns `{result, touched, selection?}`. `selection` contains the entities selected by the latest JSON `limit`, before a following traversal such as `sources({kind:"calls"})`; `result.items` contains the caller sites and `touched.relations` contains the traversed call relations. This keeps ranked hot functions visible even when no static callers were resolved. The CLI `--inspect` option prints the same evidence with the display `--limit` applied independently to each collection and explicit truncation counts.
- **IDs** are `provider:kind:file#qualifiedName@line:column`, so overloads differ; a site's id includes its start and end positions. End positions are 1-based and the end column is the one after the last character.

For import rules, use `typescript({ tsconfig: "tsconfig.json", mode: "imports" })`. It collects modules, import and re-export edges, external packages and their import sites. It omits the raw source-tree catalog and rejects extensions and explicit symbol collection. Queries for omitted families such as declarations and heritage report `not-collected`.

Use `includeSymbolRelations: false` without imports mode to keep the source tree while skipping symbol relations and member facts. The default collects both. Review mode still produces its separate review evidence.

The TypeScript provider follows imports and re-exports inside ambient modules. Import and import-site queries report `not-collected` for triple-slash references, AMD dependencies and matching declaration files (`.d.ts`, `.d.mts`, `.d.cts`). Declaration files stay outside the graph. External package sites remain queryable even when the package is missing from the root manifest. Traversing those sites with `imports({ external: true })` or `reachable({ external: true })` produces an import limit, as does following a specifier that fails TypeScript resolution with `dependencyTypes: "installed"`. Use an exports-aware resolution mode such as NodeNext to check package subpaths. Snapshot-only runs cannot verify installed exports.

```sh
arch-engine query [--rev REV [--repo DIR] [--history-base BASE] [--profile FILE [--source-root DIR] | --runtime-manifest FILE] | --dir DIR] [--tsconfig FILE] [--cache-dir DIR] [--one | --explain | --expect N | --inspect] [--limit N] '<steps JSON>' | @steps.json
```

The command captures through `captureGit` or `captureDirectory` and prints one JSON answer, cut to `--limit` entities (default 50, `truncated` says how many were cut). `--history-base BASE` requires `--rev HEAD`; both endpoints are resolved and the history range is captured at those pinned commits. `--profile FILE` accepts a user-supplied V8 profile and requires `--rev` as its asserted source revision. `--runtime-manifest FILE` accepts the capture-kit manifest; its revision is authoritative when present, otherwise `--rev` is required as an assertion. A supplied `--rev` must match a manifest revision. Use one profile input flag.

The CLI binds bare profile URLs to the `--repo` directory by default. Use `--profile FILE --source-root DIR` to name the directory used during recording. Relative flag paths resolve from the current directory. Pass the same directory as `sourceRoot` when calling `captureCpuProfile({ profile, revision, sourceRoot })` directly. For manifest input, the engine reads `sourceRoot` from the manifest. A capture-kit checkout basename binds an absolute URL only when it occurs as one unambiguous directory segment and the remaining path exists in the snapshot. Negative integer profile time deltas contribute zero microseconds; non-integer deltas remain invalid. For a Git subdirectory, use the same directory for `captureGit` and `captureGitHistory`. History follows renames across that directory boundary and returns paths relative to it.

The CLI selects providers from `LANGUAGE_REGISTRY` over captured and uncaptured paths: TypeScript when the tsconfig was captured, Rust via its bundled grammar, Python/Go/Ruby via their query tables and vendored WASM grammars, YAML for captured YAML files, WGSL/WESL (including `wesl.toml`) through its bundled Naga bridge and WESL import scanner, and `unavailable` entries for listed languages without an installed grammar or failed parsers so missing coverage reports `not-collected` rather than zero. Exit 0 is an answer, 1 is `none`, `several`, `not-collected` or a failed `--expect`, 2 is bad steps or input.

- **Store cache.** `openEngine` reuses stores when the snapshot and every provider configuration have stable cache identities. Custom providers set `configKey`, extension queries set `FactQuery.cacheKey` (plus `EngineExtension.cacheKey` for normalised extensions), Rust sets `parserKey`, and tree-sitter providers include grammar and query SHA-256 digests in `configKey`; missing identities and runs using installed dependency types bypass reuse. To persist a cache, pass `cacheDirectory` with the actual `cacheRepositoryRoot`; the CLI resolves the Git checkout root automatically. Both `diskStoreCache(dir, { excludeRoots })` and `openEngine` reject directories inside those roots. Pass `cache: false` to bypass caching. Disk entries are gzip-compressed V8 serialization version 8 named by `storeCacheFileName(key)` as `<key>.v8.gz`; v7 JSON and earlier entries are misses. `compilerIdentity()` from `arch-engine/engine` identifies TypeScript 7, its native executable and libraries, the legacy compiler, and the resolver, printer, provider and evidence versions. When it returns `undefined`, TypeScript providers bypass cache reads and writes.

## Rule diagnostics

`/gate` runs a project's rules as one gate and says what the gate actually looks at. A `ScopedRule` declares `scope` (query steps selecting its subjects), optionally a `target` query it expects to exist and a `minPopulation`; its `check(subjects, view, anchors)` receives the selected subjects, a read-only query view for evidence outside them, and the resolved anchor entities keyed by name. `runGate(engine, config)` takes the rules it runs (`rules`), the selector keys that fail the gate (`gating`), the rules the project defines (`defined`; any not run is `unregistered`) and the baseline (`{file, entries}`, matched by finding id, path and WHAT text), and returns a census. A `ScopedRule` must declare a distinct `selector` when multiple rules in `rules` share one finding id; otherwise the id is also its selector key. Duplicate effective selector keys in `rules` are rejected before any rule executes. A rule written for `runArchitecture` can be wrapped as `{id, legacy}`; it has no scope and shows `undeclared`.

A rule can declare `anchors: { [name]: (open) => Query }` when its check depends on specific entities. Each builder starts from a fresh query, independent of the scope, target and other anchors. The runner calls `check` only after every anchor query completes and returns exactly one entity. Use the entity directly, as in the [storage gate](../examples/05-query-gallery/gate.cjs), where the rule uses the resolved declaration's file and catches renames of `writeRecord`.

The census lists each anchor's name, observed count and state. A `resolved` anchor includes its location. A complete zero or multiple match is `anchor-missing` or `anchor-ambiguous`. A blocking query limit produces `anchor-incomplete` even when the observed count is one, and the anchor row includes those limits. The first invalid anchor sets the rule flag. A gating rule fails for every invalid anchor, regardless of `failOn.incomplete`. Report-only rules show anchor states without anchor failures. When an invalid anchor skips a check, unmatched baseline entries for that rule ID stay pending until the check can run.

Each census row has the scope funnel (the count after each step), the target count, findings split into new, accepted and stale, and one flag. Alongside the anchor states, flags include `unregistered`, `undeclared`, `incomplete`, `empty-scope`, `empty-target`, `below-min-population`, `outside-scope` (a finding outside the final subjects' files and the rule's `locations`), `stale`, `fully-baselined`, `report-only` or `ok`. Zero candidates is never `ok`: a rule with candidates and zero findings is. A gating rule fails when its scope is incomplete, it has a new finding, it falls below its declared `minPopulation`, or its declared target query is complete and matches nothing. Set `failOn.emptyTarget` to apply the same target check to report-only rules. Target and evidence incompleteness are reported and fail only when `failOn.incomplete` is enabled. Stale entries and fully baselined rules are states; `failOn` turns them into failures. Set `failOn.outsideScope` to fail on findings outside the declared scope and allowed locations, including baselined findings.

Each row keeps incomplete limits separately by source (`incompleteLimits.scope`, `.target` and `.evidence`) so a missing subject cannot be mistaken for missing evidence.

Coverage is the union of every rule's subject scope, anchor queries and evidence queries: the entities each step selected and the import and call edges its steps followed. It is counted for modules, declarations, import edges and call edges (edges between collected entities only), per folder, with the folders no rule touches and the nodes only report-only rules cover. Per-selector rows include the identities in each subject and evidence set. Rules without a scope contribute nothing.

```sh
arch-engine rules diagnose --rules FILE [--rev REV [--repo DIR] | --dir DIR] [--tsconfig FILE] [--json] [--limit N]
```

`FILE` is the project's gate module (`module.exports = { rules, gating, … }`, or a `gate` or `default` export), loaded in-process like a lint config; the analysed snapshot is never executed. `model(snapshot)` in it builds the facts legacy rules read. Text or `--json` output is cut to `--limit` rows per list, including per-selector coverage rows (flagged rules first). Exit 0 the gate passes, 1 it fails, 2 bad flags or input.

## Build and consume

Node 22.20 or newer; pnpm 11.20.0:

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm pack
```

`check` builds JavaScript/declarations, checks types (including CommonJS and ESM callers), lints and runs focused tests. Both formats share one CommonJS implementation; ESM facades reference its values, preserving query identity across `import` and `require`.

Install the packed tarball as a file dependency, or pin an exact commit containing the checked-in `dist` files:

```json
"arch-engine": "file:./path/to/arch-engine-<version>.tgz"
```

There is no prepare/install build or consumer-time compilation. The repository keeps `"private": true` in `package.json` so the root is not published directly; The package includes compiled `dist/` entrypoints, `skills/` (`arch-engine-query`), the runnable `examples/` and this reference. See [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) for bundled components and their licences.
