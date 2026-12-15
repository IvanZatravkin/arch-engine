"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.runGate = void 0;
const source_globs_1 = require("../core/source-globs");
const query_1 = require("../engine/query");
const baseline_1 = require("./baseline");
const coverage_1 = require("./coverage");
const rule_1 = require("./rule");
const inspectQuery = (engine, build) => {
    const query = build(engine.query());
    return { ...query.inspect(), steps: query.toJSON() };
};
const incompleteLimits = (limits, steps = []) => (0, query_1.blockingLimits)(steps, limits);
const resolveAnchor = (name, { result, steps, touched }) => {
    const limits = incompleteLimits(result.limits, steps.steps);
    const count = result.items.length;
    const state = limits.length > 0 ? "anchor-incomplete"
        : count === 0 ? "anchor-missing"
            : count > 1 ? "anchor-ambiguous"
                : "resolved";
    const entity = state === "resolved" ? result.items[0] : undefined;
    const row = { name, state, count, limits, location: entity?.location };
    return { row, entity, touched };
};
const execute = (engine, rule, model) => {
    if (!(0, rule_1.isScoped)(rule))
        return { evidence: [], findings: rule.legacy(model()), rule };
    const scope = inspectQuery(engine, rule.scope);
    const target = rule.target === undefined ? undefined : inspectQuery(engine, rule.target);
    const anchors = Object.entries(rule.anchors ?? {}).map(([name, build]) => resolveAnchor(name, inspectQuery(engine, build)));
    const evidence = [];
    const resolved = Object.fromEntries(anchors.flatMap(({ row, entity }) => entity === undefined ? [] : [[row.name, entity]]));
    const view = engine.watch(({ touched, limits, steps }) => evidence.push({ touched, limits, steps }));
    const findings = anchors.every(({ row }) => row.state === "resolved") ? rule.check(scope.result.items, view, resolved) : undefined;
    return { evidence, findings, rule, scope, target, anchors };
};
const anchorFailures = (row) => (row.anchors ?? []).flatMap(({ name, state, count }) => {
    if (state === "resolved")
        return [];
    if (state === "anchor-incomplete")
        return [`${row.id}: anchor '${name}' is incomplete`];
    return [`${row.id}: anchor '${name}' matches ${String(count)} items`];
});
const selectorOf = (rule) => (0, rule_1.isScoped)(rule) ? rule.selector ?? rule.id : rule.id;
const placeOf = ({ source }) => `${source.filePath}${source.line === undefined ? "" : `:${String(source.line)}`}`;
const flagOf = (row, declared) => {
    const { population, target, minPopulation, findings } = row;
    if (!declared)
        return "undeclared";
    const anchorState = row.anchors?.find(({ state }) => state !== "resolved")?.state;
    if (anchorState !== undefined && anchorState !== "resolved")
        return anchorState;
    if (Object.values(row.incomplete).some(Boolean))
        return "incomplete";
    if (population === 0)
        return "empty-scope";
    if (target?.count === 0)
        return "empty-target";
    if (minPopulation !== undefined && (population ?? 0) < minPopulation)
        return "below-min-population";
    if (findings.outside > 0)
        return "outside-scope";
    if (findings.stale > 0)
        return "stale";
    if (findings.accepted > 0 && findings.new === 0)
        return "fully-baselined";
    return row.gating ? "ok" : "report-only";
};
const runGate = (engine, config, model = () => {
    throw new Error("A legacy rule needs facts: pass a model to runGate, or set `model` in the gate config.");
}) => {
    const executions = config.rules.map((rule) => execute(engine, rule, model));
    const entries = config.baseline?.entries ?? [];
    const { acceptedIndexes, stale } = (0, baseline_1.matchBaseline)(executions.flatMap(({ findings }) => findings ?? []), entries);
    const skipped = new Set(executions.filter(({ findings }) => findings === undefined).map(({ rule }) => rule.id));
    // Baseline entries are keyed by rule id, which multiple selectors can share.
    const staleEntries = stale.filter(({ rule }) => !skipped.has(rule));
    const accepted = new Set(acceptedIndexes);
    let occurrence = 0;
    const staleSeen = new Set();
    const rows = executions.map(({ rule, findings = [], scope, target, anchors, evidence }) => {
        const acceptedOccurrences = findings.map(() => accepted.has(occurrence++));
        const allowed = new Set(scope?.result.items.map(({ location }) => location.file));
        const extra = ((0, rule_1.isScoped)(rule) ? rule.locations ?? [] : []).map(source_globs_1.globRegex);
        const outside = scope === undefined ? [] : findings.filter(({ source }) => !allowed.has(source.filePath) && !extra.some((pattern) => pattern.test(source.filePath)));
        const stale = staleSeen.has(rule.id) ? 0 : staleEntries.filter(({ rule: id }) => id === rule.id).reduce((sum, { count }) => sum + (count ?? 1), 0);
        staleSeen.add(rule.id);
        const scopeLimits = incompleteLimits(scope?.result.limits ?? [], scope?.steps.steps);
        const targetLimits = incompleteLimits(target?.result.limits ?? [], target?.steps.steps);
        const evidenceLimits = evidence.flatMap(({ limits, steps }) => incompleteLimits(limits, steps));
        const selector = selectorOf(rule);
        const base = {
            ...(anchors?.length ? { anchors: anchors.map(({ row }) => row) } : {}),
            findings: {
                accepted: acceptedOccurrences.filter(Boolean).length,
                new: acceptedOccurrences.filter((isAccepted) => !isAccepted).length,
                outside: outside.length, outsidePlaces: outside.slice(0, 10).map(placeOf), stale,
            },
            funnel: scope?.result.trace ?? [],
            gating: config.gating.includes(selector),
            id: selector,
            ...((0, rule_1.isScoped)(rule) ? { ruleId: rule.id } : {}),
            incomplete: { evidence: evidenceLimits.length > 0, scope: scopeLimits.length > 0, target: targetLimits.length > 0 },
            incompleteLimits: { evidence: evidenceLimits, scope: scopeLimits, target: targetLimits },
            minPopulation: (0, rule_1.isScoped)(rule) ? rule.minPopulation : undefined,
            notCollected: [...new Set([...scopeLimits, ...targetLimits, ...evidenceLimits].map(({ detail }) => detail))],
            population: scope?.result.items.length,
            scope: scope?.steps,
            target: target === undefined ? undefined : { count: target.result.items.length, funnel: target.result.trace, steps: target.steps },
        };
        return { ...base, flag: flagOf(base, scope !== undefined) };
    });
    const registered = new Set(config.rules.map(selectorOf));
    const missing = new Map();
    for (const rule of config.defined ?? [])
        if (!registered.has(selectorOf(rule)))
            missing.set(selectorOf(rule), rule);
    const unregistered = [...missing].map(([selector, rule]) => ({
        findings: { accepted: 0, new: 0, outside: 0, outsidePlaces: [], stale: 0 }, flag: "unregistered", funnel: [], gating: false, id: selector,
        ...(selectorOf(rule) === rule.id ? {} : { ruleId: rule.id }),
        incomplete: { scope: false, target: false, evidence: false },
        incompleteLimits: { scope: [], target: [], evidence: [] },
        notCollected: [], scope: (0, rule_1.isScoped)(rule) ? rule.scope(engine.query()).toJSON() : undefined,
    }));
    const contributions = executions.flatMap(({ rule, scope, anchors, evidence }) => {
        const selector = selectorOf(rule);
        return scope === undefined ? [] : [{ gating: config.gating.includes(selector), selector, subjects: scope.touched, evidence: [...(anchors ?? []), ...evidence].map(({ touched }) => touched) }];
    });
    const failures = rows.flatMap((row) => [
        ...(row.gating ? anchorFailures(row) : []),
        ...(row.gating && row.findings.new > 0 ? [`${row.id}: ${String(row.findings.new)} new finding(s)`] : []),
        ...(row.gating && row.minPopulation !== undefined && (row.population ?? 0) < row.minPopulation
            ? [`${row.id}: ${String(row.population)} subject(s), below the declared minimum ${String(row.minPopulation)}`] : []),
        ...((row.gating || config.failOn?.emptyTarget) && row.target?.count === 0 && !row.incomplete.target
            ? [`${row.id}: declared target matches nothing`] : []),
        ...(config.failOn?.outsideScope === true && row.findings.outside > 0
            ? [`${row.id}: ${String(row.findings.outside)} outside-scope finding(s)`] : []),
        ...(config.failOn?.fullyBaselined === true && row.findings.accepted > 0 && row.findings.new === 0 ? [`${row.id}: every finding is baselined`] : []),
        ...(row.gating && row.incomplete.scope ? [`${row.id}: scope is incomplete; subjects could not be fully collected`] : []),
        ...(config.failOn?.incomplete === true && (row.incomplete.target || row.incomplete.evidence) ? [`${row.id}: target or evidence is incomplete`] : []),
    ]);
    if (config.failOn?.stale === true && staleEntries.length > 0)
        failures.push(`baseline: ${String(staleEntries.length)} stale entr(ies)`);
    return {
        baseline: config.baseline === undefined ? undefined : { entries: entries.length, file: config.baseline.file, stale: staleEntries },
        coverage: (0, coverage_1.measureCoverage)(engine.graph, contributions),
        failures, rules: [...rows, ...unregistered], snapshot: engine.graph.snapshot,
        summary: { gating: rows.filter((row) => row.gating).length, rules: rows.length + unregistered.length, unregistered: unregistered.length },
        v: 1,
    };
};
exports.runGate = runGate;
