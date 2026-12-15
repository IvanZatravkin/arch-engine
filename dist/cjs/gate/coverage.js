"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.measureCoverage = void 0;
/** Purpose: Count how much of the snapshot graph the rules look at, by node kind and folder, and name the regions no rule touches. */
const node_path_1 = __importDefault(require("node:path"));
const engine_1 = require("../engine");
const KINDS = ["modules", "declarations", "importEdges", "callEdges"];
/** Only edges between collected entities can be walked, so only they count. */
const edgeNodes = (graph, kinds) => graph.relations(kinds).filter(({ resolved, to }) => resolved && to !== undefined)
    .map((relation) => ({ file: relation.location.file, key: (0, engine_1.relationKey)(relation) }));
const universe = (graph) => ({
    callEdges: edgeNodes(graph, ["calls"]),
    declarations: graph.entities("declaration").map(({ id, location }) => ({ file: location.file, key: id })),
    importEdges: edgeNodes(graph, ["imports", "re-exports"]),
    modules: graph.entities("module").map(({ id, location }) => ({ file: location.file, key: id })),
});
const touchedKeys = ({ entities, relations }) => ({
    callEdges: relations.filter(({ kind, resolved, to }) => kind === "calls" && resolved && to !== undefined).map(engine_1.relationKey),
    declarations: entities.filter(({ kind }) => kind === "declaration").map(({ id }) => id),
    importEdges: relations.filter(({ kind, resolved, to }) => (kind === "imports" || kind === "re-exports") && resolved && to !== undefined).map(engine_1.relationKey),
    modules: entities.filter(({ kind }) => kind === "module").map(({ id }) => id),
});
const folders = (file) => {
    const chain = ["."];
    for (let folder = node_path_1.default.posix.dirname(file); folder !== "."; folder = node_path_1.default.posix.dirname(folder))
        chain.splice(1, 0, folder);
    return chain;
};
const blank = () => Object.fromEntries(KINDS.map((kind) => [kind, { covered: 0, reportOnlyOnly: 0, total: 0 }]));
const keysByKind = () => Object.fromEntries(KINDS.map((kind) => [kind, new Set()]));
const measureCoverage = (graph, contributions) => {
    const gated = keysByKind();
    const reported = keysByKind();
    const byRule = contributions.map(({ selector, gating, subjects, evidence }) => {
        const subjectKeys = touchedKeys(subjects);
        const evidenceByEvaluation = evidence.map(touchedKeys);
        const evidenceKeys = keysByKind();
        for (const keys of evidenceByEvaluation)
            for (const kind of KINDS)
                for (const key of keys[kind])
                    evidenceKeys[kind].add(key);
        const tally = (sets) => Object.fromEntries(KINDS.map((kind) => {
            const keys = new Set(sets.flatMap((set) => [...set[kind]]));
            return [kind, { covered: keys.size, reportOnlyOnly: 0, total: keys.size }];
        }));
        for (const kind of KINDS) {
            for (const key of new Set([...subjectKeys[kind], ...evidenceKeys[kind]]))
                (gating ? gated : reported)[kind].add(key);
        }
        return {
            evidence: tally([evidenceKeys]), evidenceKeys: Object.fromEntries(KINDS.map((kind) => [kind, [...evidenceKeys[kind]]])),
            selector, subjectKeys, subjects: tally([subjectKeys]),
        };
    });
    const byFolder = new Map();
    const nodes = universe(graph);
    for (const kind of KINDS) {
        for (const { key, file } of nodes[kind]) {
            const isGated = gated[kind].has(key);
            const isCovered = isGated || reported[kind].has(key);
            for (const folder of folders(file)) {
                const counts = byFolder.get(folder) ?? blank();
                byFolder.set(folder, counts);
                counts[kind].total += 1;
                if (isCovered)
                    counts[kind].covered += 1;
                if (isCovered && !isGated)
                    counts[kind].reportOnlyOnly += 1;
            }
        }
    }
    const size = (tallies) => KINDS.reduce((sum, kind) => sum + tallies[kind].total, 0);
    const gap = (tallies) => size(tallies) - KINDS.reduce((sum, kind) => sum + tallies[kind].covered, 0);
    const rows = [...byFolder].filter(([folder]) => folder !== ".").map(([folder, tallies]) => ({ folder, ...tallies }))
        .sort((left, right) => gap(right) - gap(left) || left.folder.localeCompare(right.folder));
    const dark = new Set([...byFolder].filter(([, tallies]) => size(tallies) > 0 && gap(tallies) === size(tallies)).map(([folder]) => folder));
    const uncovered = [...byFolder].filter(([folder]) => dark.has(folder) && (folder === "." || !dark.has(node_path_1.default.posix.dirname(folder))))
        .map(([folder, tallies]) => ({ folder, nodes: size(tallies) }));
    return { byRule, folders: rows, kinds: byFolder.get(".") ?? blank(), uncovered };
};
exports.measureCoverage = measureCoverage;
