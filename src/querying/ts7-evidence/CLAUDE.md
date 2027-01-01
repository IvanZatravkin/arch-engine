# src/querying/ts7-evidence
Collect serializable review evidence from a captured TypeScript session. The parent review-evidence.ts composes the declaration index, batched semantic lookups, module decisions, signatures and relation projections. Keep handles local to that session. An overload chosen by the checker does not prove which implementation runs.

No host filesystem, process, rule or target execution access. Keep each TypeScript file within 300 lines. Use the engine's pnpm check for validation.
