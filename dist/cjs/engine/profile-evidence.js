"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.profileEvidence = void 0;
const profile_source_map_1 = require("./profile-source-map");
const family = "cpu-profile-by-function";
const validPosition = (n) => Number.isSafeInteger(n) && n >= 0;
const externalFrame = ({ url, functionName, lineNumber, columnNumber }) => (!url && ((lineNumber === -1 && columnNumber === -1) || /^\((?:root|program|idle|garbage collector)\)$/u.test(functionName))) ||
    /^(?:node:|native[ :]|internal\/)/iu.test(url) || /(?:^|[/\\])node_modules[/\\]/u.test(url);
const profileEvidence = (capture, typescript, capturedFiles) => {
    const limits = [];
    const limitScopes = new Map();
    const addLimit = (detail, file) => {
        const limit = { kind: "not-collected", provider: "cpu-profile", detail, ...(file ? { location: { file } } : {}) };
        limits.push(limit);
        limitScopes.set(limit, { families: [family], ...(file ? { paths: [file] } : {}) });
    };
    let raw;
    try {
        raw = JSON.parse(capture.profile);
    }
    catch {
        addLimit("CPU profile is not valid JSON.");
        return output([], limits, limitScopes);
    }
    const candidate = raw;
    if (!candidate || !Array.isArray(candidate.nodes) || !Array.isArray(candidate.samples) || !Array.isArray(candidate.timeDeltas) || candidate.samples.length !== candidate.timeDeltas.length ||
        !candidate.nodes.every((node) => Boolean(node && Number.isSafeInteger(node.id) && node.callFrame && typeof node.callFrame.url === "string" &&
            typeof node.callFrame.functionName === "string" && Array.isArray(node.children ?? []) &&
            (externalFrame(node.callFrame) || (validPosition(node.callFrame.lineNumber) && validPosition(node.callFrame.columnNumber)))))) {
        addLimit("CPU profile lacks a complete nodes, samples, and timeDeltas series.");
        return output([], limits, limitScopes);
    }
    const profile = candidate;
    const nodes = new Map();
    const parent = new Map();
    for (const node of profile.nodes) {
        if (nodes.has(node.id)) {
            addLimit("CPU profile has invalid or duplicate node identities.");
            return output([], limits, limitScopes);
        }
        nodes.set(node.id, node);
        for (const child of node.children ?? []) {
            if (!Number.isSafeInteger(child) || parent.has(child)) {
                addLimit("CPU profile has duplicate or invalid parent links.");
                return output([], limits, limitScopes);
            }
            parent.set(child, node.id);
        }
    }
    const checked = new Set();
    if ([...parent.keys()].some((id) => !nodes.has(id)) || [...nodes.keys()].some((id) => {
        const chain = new Set();
        for (let current = id; current !== undefined && !checked.has(current); current = parent.get(current)) {
            if (chain.has(current))
                return true;
            chain.add(current);
        }
        for (const visited of chain)
            checked.add(visited);
        return false;
    })) {
        addLimit("CPU profile has a missing child node or cyclic call tree.");
        return output([], limits, limitScopes);
    }
    if (profile.samples.some((id) => !nodes.has(id)) || profile.timeDeltas.some((d) => !Number.isSafeInteger(d))) {
        addLimit("CPU profile has invalid sample references or time deltas.");
        return output([], limits, limitScopes);
    }
    const sampledNodes = new Set();
    for (const sample of profile.samples)
        for (let id = sample; id !== undefined && !sampledNodes.has(id); id = parent.get(id))
            sampledNodes.add(id);
    const files = new Set(Object.keys(capturedFiles));
    const clean = (value) => value.replace(/[?#].*$/u, "").replace(/^\.\//u, "");
    const maps = capture.maps.map(({ script, text }) => {
        const key = clean(script);
        try {
            return { key, parsed: text === undefined ? undefined : (0, profile_source_map_1.parseProfileSourceMap)(text) };
        }
        catch {
            return { key };
        }
    });
    const mapFor = (url) => {
        const script = clean(url);
        const ranked = maps.map((map) => {
            const stripped = map.key.replace(/^bundle\//u, "");
            const score = map.key === script ? Infinity :
                script.endsWith(`/${map.key}`) || map.key.endsWith(`/${script}`) ? script.length + map.key.length :
                    script.endsWith(`/${stripped}`) ? stripped.length : 0;
            return { map, score };
        }).filter(({ score }) => score > 0).sort((a, b) => b.score - a.score);
        return ranked[0]?.score === ranked[1]?.score && ranked.length > 1 ? null : ranked[0]?.map;
    };
    const declarations = typescript.flatMap(({ entities }) => entities);
    const byFile = new Map();
    for (const entity of declarations)
        if (entity.kind === "declaration" && entity.subkind === "function" && entity.name !== "default" && entity.location.endLine !== undefined && entity.location.endColumn !== undefined) {
            const group = byFile.get(entity.location.file) ?? [];
            group.push(entity);
            byFile.set(entity.location.file, group);
        }
    const matched = new Map();
    const unresolved = new Set();
    const unboundScripts = new Set();
    for (const node of profile.nodes) {
        if (!sampledNodes.has(node.id))
            continue;
        const frame = node.callFrame;
        if (externalFrame(frame))
            continue;
        const mapEntry = mapFor(frame.url);
        if (mapEntry === null) {
            unresolved.add(frame.url);
            continue;
        }
        const map = mapEntry?.parsed;
        if (mapEntry && !map) {
            unresolved.add(frame.url);
            continue;
        }
        const mapped = map ? (0, profile_source_map_1.profileMapLocation)(map, frame.lineNumber, frame.columnNumber) : undefined;
        if (map && !mapped) {
            unresolved.add(frame.url);
            continue;
        }
        const file = mapped
            ? (0, profile_source_map_1.resolveProfileSource)(mapped.source, files, map?.sourceRoot ?? capture.sourceRoot)
            : (0, profile_source_map_1.resolveDirectProfileSource)(frame.url, files, capture.sourceRoot);
        if (!file) {
            if (!mapped && frame.url)
                unboundScripts.add(frame.url);
            else
                unresolved.add(frame.url || "(frame without source URL)");
            continue;
        }
        if (!frame.functionName && frame.lineNumber === 0 && frame.columnNumber === 0) {
            unresolved.add(file);
            continue;
        }
        if (mapped && map?.sourcesContent?.[mapped.sourceIndex] != null && map.sourcesContent[mapped.sourceIndex] !== capturedFiles[file]) {
            unresolved.add(file);
            continue;
        }
        const line = mapped?.line ?? frame.lineNumber + 1;
        const column = (mapped?.column ?? frame.columnNumber) + 1;
        const candidates = (byFile.get(file) ?? []).filter((entity) => {
            const start = entity.location, endLine = start.endLine, endColumn = start.endColumn;
            return (line > start.line || (line === start.line && column >= start.column)) && (line < endLine || (line === endLine && column < endColumn));
        });
        const startOrder = (a, b) => a.line - b.line || a.column - b.column;
        const endOrder = (a, b) => a.endLine - b.endLine || a.endColumn - b.endColumn;
        candidates.sort((a, b) => startOrder(b.location, a.location) || endOrder(a.location, b.location));
        const best = candidates[0];
        if (!best || candidates.slice(1).some(({ location }) => endOrder(best.location, location) > 0 || (startOrder(best.location, location) === 0 && endOrder(best.location, location) === 0))) {
            unresolved.add(file);
            continue;
        }
        const name = mapped?.name ?? frame.functionName;
        const exactStart = line === best.location.line && column === best.location.column;
        if (!name || (!exactStart && name !== best.name)) {
            unresolved.add(file);
            continue;
        }
        matched.set(node.id, best);
    }
    for (const subject of unresolved)
        addLimit(`CPU samples could not be attributed unambiguously for ${subject}.`, files.has(subject) ? subject : undefined);
    for (const url of unboundScripts)
        addLimit(`CPU script ${url} could not be resolved inside the captured source. For an absolute Node file URL, set the recorded source root with --source-root or sourceRoot.`);
    const self = new Map(), total = new Map(), seen = new Map();
    for (let i = 0; i < profile.samples.length; i++) {
        const sampleNode = profile.samples[i];
        const micros = Math.max(0, profile.timeDeltas[i + 1] ?? profile.timeDeltas[i]);
        const leaf = matched.get(sampleNode);
        if (leaf) {
            self.set(leaf.id, (self.get(leaf.id) ?? 0) + micros);
            seen.set(leaf.id, leaf);
        }
        const visited = new Set();
        for (let id = sampleNode; id !== undefined; id = parent.get(id)) {
            const entity = matched.get(id);
            if (entity && !visited.has(entity.id)) {
                visited.add(entity.id);
                total.set(entity.id, (total.get(entity.id) ?? 0) + micros);
                seen.set(entity.id, entity);
            }
        }
    }
    if (byFile.size === 0)
        addLimit("No TypeScript or JavaScript callable declarations were collected.");
    const callTargets = new Set(typescript.flatMap(({ relations }) => relations.filter(({ kind }) => kind === "calls").map(({ to }) => to)));
    const entities = [...seen.values()].flatMap((entity) => {
        const { file } = entity.location;
        if (byFile.get(file)?.some((other) => other.id !== entity.id && other.qualifiedName === entity.qualifiedName &&
            other.name === entity.name && callTargets.has(other.id))) {
            addLimit(`Static calls to ${entity.name} in ${file} also target an overload declaration.`, file);
        }
        const selfUs = self.get(entity.id) ?? 0, totalUs = total.get(entity.id) ?? 0;
        if (!Number.isSafeInteger(selfUs) || !Number.isSafeInteger(totalUs)) {
            addLimit(`CPU timing exceeds the safe integer range for ${entity.name} in ${file}.`, file);
            return [];
        }
        return [{
                id: `cpu-profile:function:${entity.id}`, kind: "extension", subkind: family,
                provider: "cpu-profile", certainty: entity.certainty, location: entity.location, name: entity.name,
                attrs: { joinKey: entity.id, selfUs, totalUs },
            }];
    });
    return output(entities, limits, limitScopes);
};
exports.profileEvidence = profileEvidence;
const output = (entities, limits, limitScopes) => ({
    provider: "cpu-profile", entities, relations: [], limits, limitScopes, collected: new Set([family]), universe: [],
});
