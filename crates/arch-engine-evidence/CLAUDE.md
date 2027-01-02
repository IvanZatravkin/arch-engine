# arch-engine-evidence: adding a data source

Sources supply rows to single queries, batches and programs using the crates.

1. Create `src/<source>/mod.rs`, with helpers and tests beside it. Copy `src/tables/` for data the
   caller supplies, `src/coverage/` for a file the caller names, `src/cpu/` for `--inputs` data.
2. In `src/lib.rs` add `mod <source>;` and one line in `sources!`. Request fields go in brackets:
   `tables(tables: Vec<tables::DataTable>)`, several separated by `;`; name a type that
   contains a comma. Checks belong on the field's type (`nonblank`, `try_from`), so every command
   applies them.
3. Add each request field to `Capture` in `clients/query/run.d.mts`. A test fails without it.
4. Define `SOURCE` (families, collector) and `NEEDS` (`on_request: true` for a new source). Each
   `Family` has a provider, a kind and a `JoinKey`: `EntityId` or `File`.
5. Use `capture.args()` and `capture.commits()`. Only the host reads files and Git.
   `host.measured_json(path)` and `host.measured_text(path)` share one capped read per path.
   Return `Ok(None)` for absent input and a limit without rows for a revision mismatch.
6. Return one summary row per key with a unique id, the kind in `collected`, and `attrs.joinKey` only
   for a confirmed link. Keep unlinked observations as a `gap`; omit unknown values. Counts travel
   as numbers; only the display makes a sentence of them.
7. Test a measured value and a gap. `Supplied` is a host for tests; `Inputs::default()` has nothing.

**Look here before writing a reader:** TypeScript comments `arch_engine_tsrs::extract_ts_comments`, Rust
comments `arch_engine_lang_rust::extract_rust_comments`, Python comments `ProviderOutput.comments` of
the reader's output (a file without an entry wasn't read), offsets `arch_engine_runtime::runtime::line_index`,
commits and renames `arch_engine_facts::workspace::history`, file lists `listed_files`.
`arch_engine_facts::connectors::exports` provides `CoverageInput`, root and path checks,
`function_entity` and the `Functions` index. Tests can use `arch-engine-inputs/src/formats/`.

Open engines only through `open_engine` in `arch-engine-host/src/query.rs`.
