---
name: contract-design
description: Design and enforce shared contracts for a refactor split into several packets or parallel lanes, using `arch-engine query` for caller coverage and boundary checks.
---

# Contract design for multi-packet refactors

For query syntax, limits and worked examples, see the `arch-engine-query` skill.

## 1. Measure callers before freezing anything

- Query every use and every importer of what will change, following barrels and re-exports. Save the queries so they can be re-run.
- Read `limits` and truncation fields. `unresolved-import`, `unresolved-use`, `not-collected`, `uncaptured` and `parse-error` mean the baseline may be incomplete: resolve them, or record them as open coverage. A zero with such a limit is unknown, not zero.
- Name what queries cannot see (dynamic access, other repositories, other languages' resolved calls) and who checks it.
- Give every site found an owner. An unowned caller blocks the freeze.

## 2. Freeze interfaces, then split the work

- Settle producer and consumer interfaces first: signatures, error and empty cases, ordering, ownership and cleanup.
- Write shared files (types, barrels, manifests) before the lanes start, with a single owner.
- Give each lane disjoint files. A lane that needs another's file, or finds the contract wrong, reports it; it does not adapt around it.
- A changed contract goes back to its owner, who re-runs the caller queries and tells every affected lane.

## 3. Enforce boundary promises in the integration check

- Turn each important promise ("only these modules import X", "nothing calls the old API") into an executable query over the assembled tree.
- Assert the exact set of edges or occurrences, not a count, and require `expect()` to be `ok`.
- Plant one violation once and confirm the check goes red; confirm the query's scope selects the files it claims to cover.
- Say what a query does not prove. Static edges do not show runtime behaviour or ordering; keep tests for those.

## 4. Keep gates honest

- Name every changed, moved or deleted test, expected set, baseline or exception: what it detected, why it changed, and what detects that failure now.
- Never widen an allowed set, raise a limit, drop a query scope or swallow a `QueryError` to get a green run. Fix the code, or take the change to whoever owns the gate.
