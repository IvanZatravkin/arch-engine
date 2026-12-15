"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.snapshotFromFiles = exports.createSnapshot = exports.snapshotLimits = exports.VIRTUAL_ROOT = exports.evidenceIdentity = exports.withCapturedEvidence = void 0;
/** Purpose: Define the captured input every provider reads: one revision's text plus an inventory of what was not captured. */
const node_crypto_1 = require("node:crypto");
const copyEvidence = ({ history, profile }) => Object.freeze({
    ...(history === undefined ? {} : { history: Object.freeze({
            base: history.base, head: history.head, pathPrefix: history.pathPrefix,
            commits: Object.freeze(history.commits.map(({ id, parent, nameStatus, numstat }) => Object.freeze({ id, parent, nameStatus, numstat }))),
        }) }),
    ...(profile === undefined ? {} : { profile: Object.freeze({
            revision: profile.revision, revisionBinding: profile.revisionBinding, profile: profile.profile, sourceRoot: profile.sourceRoot,
            maps: Object.freeze(profile.maps.map(({ script, text }) => Object.freeze({ script, text }))),
        }) }),
});
const withCapturedEvidence = (snapshot, evidence) => ({
    ...snapshot, evidence: copyEvidence(evidence),
});
exports.withCapturedEvidence = withCapturedEvidence;
const evidenceIdentity = (evidence) => {
    const digest = (value) => (0, node_crypto_1.createHash)("sha256").update(JSON.stringify(value)).digest("hex");
    return {
        ...(evidence.history === undefined ? {} : { history: digest(evidence.history) }),
        ...(evidence.profile === undefined ? {} : { profile: digest(evidence.profile) }),
    };
};
exports.evidenceIdentity = evidenceIdentity;
exports.VIRTUAL_ROOT = "/__snapshot__";
/** Limits are the uncaptured entries that hide something a reader may need; exclusions are by design. */
const snapshotLimits = (snapshot) => snapshot.uncaptured.filter(({ kind, path: filePath, reason }) => reason !== "dependency-or-vcs-directory" &&
    (reason !== "not-selected" || kind === "directory" || /\.(?:[cm]?[jt]sx?|rs|py|go|wgsl|wesl|ya?ml)$/iu.test(filePath) ||
        /(?:^|\/)wesl\.toml$/iu.test(filePath)));
exports.snapshotLimits = snapshotLimits;
const fingerprintOf = (parts) => {
    const hash = (0, node_crypto_1.createHash)("sha256");
    const add = (...values) => values.forEach((value) => hash.update(`${value}\0`));
    for (const [filePath, text] of Object.entries(parts.files).sort(([left], [right]) => left.localeCompare(right)))
        add("f", filePath, text);
    for (const [linkPath, target] of Object.entries(parts.links).sort(([left], [right]) => left.localeCompare(right)))
        add("l", linkPath, target);
    for (const directory of [...parts.directories].sort())
        add("d", directory);
    for (const entry of [...parts.uncaptured].sort((left, right) => left.path.localeCompare(right.path)))
        add("u", entry.path, entry.kind, entry.reason);
    return hash.digest("hex");
};
const createSnapshot = (parts) => {
    const inferred = [...new Set([...Object.keys(parts.files), ...Object.keys(parts.links ?? {})]
            .flatMap((file) => {
            const directories = [];
            for (let parent = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : ""; parent !== "";) {
                directories.push(parent);
                const separator = parent.lastIndexOf("/");
                parent = separator < 0 ? "" : parent.slice(0, separator);
            }
            return directories;
        }))];
    const complete = {
        ...parts, directories: [...new Set([...(parts.directories ?? []), ...inferred])].sort(), links: parts.links ?? {},
        root: parts.root ?? exports.VIRTUAL_ROOT, uncaptured: parts.uncaptured ?? [],
    };
    const snapshot = { ...complete, fingerprint: fingerprintOf(complete) };
    return parts.evidence === undefined ? snapshot : (0, exports.withCapturedEvidence)(snapshot, parts.evidence);
};
exports.createSnapshot = createSnapshot;
/** A snapshot made from files already in memory, such as a test fixture. */
const snapshotFromFiles = (files, label = "memory", root) => (0, exports.createSnapshot)({ files, label, root, source: "memory" });
exports.snapshotFromFiles = snapshotFromFiles;
