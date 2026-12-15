"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.captureGitHistory = exports.parseNumstat = exports.changeKey = exports.parseNameStatus = void 0;
/** Purpose: Capture a bounded, pinned first-parent Git history as inert records. */
const node_util_1 = require("node:util");
const git_1 = require("./git");
const MAX_COMMITS = 200;
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_TIME_MS = 120_000;
const decode = new node_util_1.TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const text = (buffer) => decode.decode(buffer);
const parseNameStatus = (text) => {
    if (text === "")
        return [];
    if (!text.endsWith("\0"))
        throw new Error("Truncated captured name-status records");
    const fields = text.split("\0");
    const changes = [];
    for (let index = 0; index < fields.length - 1;) {
        const status = fields[index++];
        const from = fields[index++];
        if (!/^(?:A|D|M|T|U|X|B|R\d{1,3})$/u.test(status) || !from)
            throw new Error("Invalid captured name-status record");
        if (status.startsWith("R")) {
            const to = fields[index++];
            if (!to)
                throw new Error("Truncated captured rename record");
            changes.push({ path: to, previousPath: from, status: "renamed" });
        }
        else {
            const kind = status === "A" ? "added" : status === "D" ? "deleted" : "modified";
            changes.push({ path: from, status: kind });
        }
    }
    return changes;
};
exports.parseNameStatus = parseNameStatus;
const changeKey = (change) => change.previousPath === undefined ? change.path : `${change.previousPath}\0${change.path}`;
exports.changeKey = changeKey;
const parseNumstat = (text) => {
    if (text === "")
        return new Map();
    if (!text.endsWith("\0"))
        throw new Error("Truncated captured numstat records");
    const fields = text.split("\0");
    const counts = new Map();
    for (let index = 0; index < fields.length - 1;) {
        const record = /^(\d+|-)\t(\d+|-)\t(.*)$/su.exec(fields[index++]);
        if (record === null)
            throw new Error("Invalid captured numstat record");
        const count = (value) => {
            if (value === "-")
                return null;
            const parsed = Number(value);
            return Number.isSafeInteger(parsed) ? parsed : null;
        };
        let filePath = record[3];
        let previousPath;
        if (!filePath) {
            previousPath = fields[index++];
            filePath = fields[index++];
            if (!previousPath || !filePath)
                throw new Error("Truncated captured numstat rename");
        }
        const key = (0, exports.changeKey)({ path: filePath, previousPath });
        if (counts.has(key))
            throw new Error("Duplicate captured numstat path");
        counts.set(key, {
            added: count(record[1]), deleted: count(record[2]),
        });
    }
    return counts;
};
exports.parseNumstat = parseNumstat;
const captureGitHistory = (repository, baseRevision, headRevision) => {
    for (const revision of [baseRevision, headRevision]) {
        if (!revision || revision.startsWith("-") || /[\0-\x1f]/u.test(revision))
            throw new Error("Invalid Git history revision");
    }
    const started = Date.now();
    let bytes = 0;
    const run = (args) => {
        const remaining = MAX_TIME_MS - (Date.now() - started);
        if (remaining <= 0)
            throw new Error("Git history capture exceeded its time bound");
        const output = (0, git_1.runGitCapture)(repository, args, { maxBuffer: MAX_BYTES, timeout: remaining });
        bytes += output.byteLength;
        if (bytes > MAX_BYTES)
            throw new Error("Git history capture exceeded its byte bound");
        return output;
    };
    const resolve = (revision) => {
        const commit = text(run(["rev-parse", "--verify", "--end-of-options", `${revision}^{commit}`])).trim();
        if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(commit))
            throw new Error("Git returned an invalid commit id");
        return commit;
    };
    const base = resolve(baseRevision);
    const head = resolve(headRevision);
    const pathPrefix = text(run(["rev-parse", "--show-prefix"])).replace(/\n$/u, "");
    const rowsText = text(run(["rev-list", "--first-parent", "--reverse", "--parents", "--max-count", String(MAX_COMMITS + 1), `${base}..${head}`, "--"])).trim();
    const rows = rowsText ? rowsText.split("\n").map((line) => line.split(" ")) : [];
    if (rows.length > MAX_COMMITS)
        throw new Error(`Git history exceeds ${MAX_COMMITS} first-parent commits`);
    const commits = [];
    let parent = base;
    for (const row of rows) {
        const [id, firstParent] = row;
        if (!id || firstParent !== parent || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(id)) {
            throw new Error("Git history does not contain a complete first-parent path from base to head");
        }
        const diff = ["diff", "--no-relative", "--no-ext-diff", "--no-textconv", "-M"];
        const nameStatus = text(run([...diff, "--name-status", "-z", firstParent, id, "--"]));
        const numstat = text(run([...diff, "--numstat", "-z", firstParent, id, "--"]));
        (0, exports.parseNameStatus)(nameStatus);
        (0, exports.parseNumstat)(numstat);
        commits.push({ id, parent: firstParent, nameStatus, numstat });
        parent = id;
    }
    if (parent !== head)
        throw new Error("Git history does not reach the pinned head commit");
    return { base, head, ...(pathPrefix ? { pathPrefix } : {}), commits };
};
exports.captureGitHistory = captureGitHistory;
