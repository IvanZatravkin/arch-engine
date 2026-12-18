/** Purpose: Keep scoped call queries incomplete when a provider refused sites that may match them. */
import { relationMatchesRole, ofKind, siteMatches } from "./evaluate-relations";
import type { Entity, Limit, Relation } from "./schema";
import { labelOf, type Step } from "./steps";
import type { Store } from "./store";

const refused = (relation: Relation): boolean =>
  relation.kind === "calls" && !relation.resolved && typeof relation.attrs?.reason === "string";

const skipDispatch = (relation: Relation, targetName: string | undefined, names: ReadonlySet<string> | undefined): boolean => {
  const calleeName = relation.attrs?.calleeName;
  if (relation.provider !== "rust" || relation.attrs?.reason !== "dispatch" ||
    typeof calleeName !== "string" || calleeName.length === 0) return false;
  return targetName !== undefined ? calleeName !== targetName : names?.has(calleeName) === false;
};

const callNames = (input: readonly Entity[] | undefined, provider: string): ReadonlySet<string> | undefined => {
  if (input === undefined || input.length === 0 || !input.every(({ kind, name }) =>
    (kind === "declaration" || kind === "member") && typeof name === "string" && name.length > 0)) return undefined;
  const names = new Set(input.filter(({ provider: owner }) => owner === provider).map(({ name }) => name!));
  return names.size > 0 ? names : undefined;
};

const relationsForStep = (
  store: Store,
  step: Step,
  eligible: readonly string[],
  input: readonly Entity[] | undefined,
  output: readonly Entity[],
): Relation[] => {
  const [name, arg] = step;
  if (name === "sites" && arg?.target !== undefined && (arg.kind === undefined || arg.kind === "call")) {
    const matched = new Set(output.map(({ id }) => id));
    const sites = ofKind(store, input, "site").filter((site) => site.subkind === "call" && !matched.has(site.id) && siteMatches(site, arg));
    return sites.flatMap(({ id }) => store.outgoing(id, ["calls"]).filter(refused).filter(({ provider }) => eligible.includes(provider))
      .filter((relation) => !skipDispatch(relation, arg.target?.name, undefined)));
  }
  if (name === "sources" && (arg?.kind === undefined || arg.kind === "calls") && input !== undefined && input.length > 0) {
    return store.relations(["calls"]).filter((relation) => refused(relation) && eligible.includes(relation.provider) &&
      input.some(({ provider }) => provider === relation.provider) && relationMatchesRole(relation, arg?.role))
      .filter((relation) => !skipDispatch(relation, undefined, callNames(input, relation.provider)));
  }
  if (name === "targets" && (arg?.kind === undefined || arg.kind === "calls") && input !== undefined) {
    return input.flatMap(({ id, provider }) => eligible.includes(provider) ? store.outgoing(id, ["calls"]) : [])
      .filter((relation) => refused(relation) && relationMatchesRole(relation, arg?.role));
  }
  return [];
};

interface RefusedSite {
  readonly id: string;
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly toText: string;
  readonly reason: string;
}

const compare = (left: RefusedSite, right: RefusedSite): number =>
  left.file.localeCompare(right.file) || left.line - right.line || left.column - right.column ||
  left.toText.localeCompare(right.toText) || left.reason.localeCompare(right.reason);

const limitFor = (provider: string, step: Step, index: number, relations: readonly Relation[], store: Store): Limit | undefined => {
  const sites = new Map<string, RefusedSite>();
  for (const relation of relations) {
    if (relation.provider !== provider) continue;
    const site = store.get(relation.from);
    const reason = relation.attrs?.reason;
    if (site === undefined || site.kind !== "site" || typeof reason !== "string") continue;
    const row = {
      id: site.id, file: site.location.file, line: site.location.line, column: site.location.column,
      toText: relation.toText ?? site.text ?? "", reason,
    };
    const previous = sites.get(site.id);
    if (previous === undefined || compare(row, previous) < 0) sites.set(site.id, row);
  }
  const sorted = [...sites.values()].sort(compare);
  if (sorted.length === 0) return undefined;
  const counts = new Map<string, number>();
  for (const { reason } of sorted) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  const reasons = [...counts].sort(([left], [right]) => left.localeCompare(right)).map(([reason, count]) => `${reason} ${count}`).join(", ");
  const first = sorted[0]!;
  const places = sorted.slice(0, 5).map(({ file, line, column, toText, reason }) => `${file}:${line}:${column} ${toText} (${reason})`).join(", ");
  const more = sorted.length > 5 ? `, and ${sorted.length - 5} more` : "";
  return {
    detail: `${provider} refused ${sorted.length} call site${sorted.length === 1 ? "" : "s"} that may reach the target (${reasons}) at step ${index + 1}, ${labelOf(step)}: ${places}${more}; the count is only a lower bound`,
    kind: "unresolved-call", location: { file: first.file, line: first.line, column: first.column }, provider,
  };
};

export const refusedCallLimits = (
  store: Store,
  step: Step,
  index: number,
  eligible: readonly string[],
  input: readonly Entity[] | undefined,
  output: readonly Entity[],
): Limit[] => {
  const relations = relationsForStep(store, step, eligible, input, output);
  return eligible.flatMap((provider) => {
    const limit = limitFor(provider, step, index, relations, store);
    return limit === undefined ? [] : [limit];
  });
};
