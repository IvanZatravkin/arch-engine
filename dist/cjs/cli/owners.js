"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.runOwners = void 0;
/** Purpose: The `arch-engine owners` command: verify shared owners via engine facts, sync ARCHLENS.md safely, emit ESLint snippets, and run advisory checks. */
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const engine_1 = require("../engine");
const querying_1 = require("../querying");
const rules_1 = require("../rules");
const snapshot_1 = require("../snapshot");
const git_1 = require("../snapshot/git");
const args_1 = require("./args");
const owners_fs_1 = require("./owners-fs");
const USAGE = "Usage: arch-engine owners [--config FILE] [--tsconfig FILE] [--dir DIR | --rev REV [--repo DIR]] [--check] [--eslint] [--advisory] [--base REF] [--json]";
const splitNullPaths = (buffer) => buffer.toString("utf8").split("\0").filter((entry) => entry.length > 0);
const captureSnapshot = (dir, rev, repo) => {
    const extra = {
        capture: (filePath) => (0, snapshot_1.defaultCapture)(filePath) ||
            filePath.endsWith(".md") ||
            filePath === "arch-owners.json",
    };
    return rev === undefined ? (0, snapshot_1.captureDirectory)(dir, node_path_1.default.basename(node_path_1.default.resolve(dir)), extra) : (0, snapshot_1.captureGit)(repo, rev, extra);
};
const loadManifest = (snapshot, dir, rev, repo, configPath, explicitConfig) => {
    const normalized = configPath.replace(/\\/gu, "/").replace(/^\.\//u, "");
    if (rev === undefined) {
        const file = node_path_1.default.isAbsolute(configPath) ? configPath : node_path_1.default.resolve(dir, configPath);
        return { text: node_fs_1.default.readFileSync(file, "utf8"), source: `${configPath} (working tree)`, label: configPath };
    }
    if (!node_path_1.default.isAbsolute(configPath) && snapshot.files[normalized] !== undefined) {
        return { text: snapshot.files[normalized], source: `${normalized}@${rev}`, label: `${normalized}@${rev}` };
    }
    if (!explicitConfig) {
        throw new args_1.UsageError(`Manifest ${normalized} not found at revision ${rev}; pass --config FILE explicitly to apply an external policy.`);
    }
    const external = node_path_1.default.isAbsolute(configPath)
        ? configPath
        : node_fs_1.default.existsSync(node_path_1.default.resolve(configPath)) ? node_path_1.default.resolve(configPath) : node_path_1.default.resolve(repo, configPath);
    return {
        text: node_fs_1.default.readFileSync(external, "utf8"),
        source: `external policy ${external} (applied to ${rev})`,
        label: external,
    };
};
const dedupeLimits = (limits) => {
    const seen = new Set();
    return limits.filter((limit) => {
        const key = `${limit.location?.file ?? ""}\0${limit.detail}`;
        return seen.has(key) ? false : (seen.add(key), true);
    });
};
const collectOwnerFacts = (snapshot, tsconfig) => {
    const presentFiles = [
        ...Object.keys(snapshot.files),
        ...snapshot.uncaptured.filter((entry) => entry.kind !== "directory").map((entry) => entry.path),
    ];
    const snapLimits = (0, snapshot_1.snapshotLimits)(snapshot).map((entry) => ({
        detail: `${entry.path} was not captured (${entry.reason}).`,
        location: { file: entry.path },
    }));
    const hasTsOrJs = Object.keys(snapshot.files).some((filePath) => /\.[cm]?[jt]sx?$/iu.test(filePath));
    const hasTsconfig = snapshot.files[tsconfig] !== undefined;
    if (!hasTsOrJs || !hasTsconfig) {
        const missing = [];
        if (!hasTsconfig)
            missing.push({ detail: `TypeScript config ${tsconfig} was not captured.` });
        if (!hasTsOrJs)
            missing.push({ detail: "No TypeScript or JavaScript files were captured." });
        return { presentFiles, uncaptured: snapshot.uncaptured, limits: dedupeLimits([...missing, ...snapLimits]) };
    }
    const engine = (0, engine_1.openEngine)(snapshot, {
        providers: [(0, engine_1.typescript)({ mode: "review", includeSymbolRelations: true, tsconfig })],
    });
    const tree = engine.facts(querying_1.sourceTreeFactsKey)[0];
    const engineLimits = (0, engine_1.readLimits)(engine);
    const coveredUncaptured = new Set(engineLimits.filter((l) => l.kind === "uncaptured" && l.location !== undefined).map((l) => l.location.file));
    const extraLimits = [
        ...(tree?.typescriptEvidence === undefined && engineLimits.length === 0 ? [{ detail: "TypeScript evidence was not produced." }] : []),
        ...(tree?.typescriptEvidence !== undefined && tree.typescriptEvidence.modules.length === 0
            ? [{ detail: "TypeScript evidence analysed zero modules." }]
            : []),
        ...snapLimits.filter((l) => l.location === undefined || !coveredUncaptured.has(l.location.file)),
    ];
    return {
        evidence: tree?.typescriptEvidence,
        presentFiles,
        uncaptured: snapshot.uncaptured,
        limits: dedupeLimits([...engineLimits, ...extraLimits]),
    };
};
const readChangedFiles = (root, base, rev) => {
    if (base === undefined)
        return undefined;
    if (base.startsWith("-") || /[\0-\x1f]/u.test(base))
        throw new args_1.UsageError(`Invalid Git base ref: ${base}`);
    if (rev !== undefined) {
        return [...new Set(splitNullPaths((0, git_1.runGitCapture)(root, ["diff", "--relative", "--name-only", "-z", "--end-of-options", `${base}...${rev}`])))];
    }
    const tracked = splitNullPaths((0, git_1.runGitCapture)(root, ["diff", "--relative", "--name-only", "-z", "--end-of-options", base]));
    const untracked = splitNullPaths((0, git_1.runGitCapture)(root, ["ls-files", "--others", "--exclude-standard", "-z"]));
    return [...new Set([...tracked, ...untracked])];
};
const formatFinding = (item) => {
    const location = item.source.line === undefined ? item.source.filePath : `${item.source.filePath}:${String(item.source.line)}`;
    return `ADVISORY [${item.ruleId}] ${location}: ${item.what}\n  Why: ${item.why}\n  Fix: ${item.how}`;
};
const printVerification = (verifications, drift, unsafe) => {
    for (const item of verifications) {
        const example = item.example === undefined ? "" : ` (example: ${item.example.file}:${String(item.example.line)})`;
        process.stdout.write(`owner ${item.declaration.id}: ${item.status}${item.signature ? ` — ${item.signature}` : ""}${example}\n`);
        for (const issue of item.issues)
            process.stderr.write(`ERROR [${issue.kind}] ${issue.id}: ${issue.message}\n`);
    }
    for (const file of drift)
        process.stderr.write(`DRIFT ${file}: ARCHLENS.md is out of sync with arch-owners.json.\n`);
    for (const message of unsafe)
        process.stderr.write(`ERROR [unsafe-guide] ${message}\n`);
};
/** Exit 0: ok (or advisory-only). 1: verification issue, drift with --check, or unsafe guide path. 2: bad flags or input. */
const runOwners = async (argv) => {
    try {
        const flags = (0, args_1.parseFlags)(argv, ["--config", "--tsconfig", "--dir", "--rev", "--repo", "--base"], ["--check", "--eslint", "--advisory", "--json"]);
        if (flags.positional.length > 0)
            throw new args_1.UsageError("Unexpected positional argument.");
        const check = flags.switches.has("--check");
        const eslint = flags.switches.has("--eslint");
        const advisory = flags.switches.has("--advisory");
        const json = flags.switches.has("--json");
        const rev = flags.values.get("--rev");
        const repo = flags.values.get("--repo") ?? ".";
        const dir = flags.values.get("--dir") ?? ".";
        const configPath = flags.values.get("--config") ?? "arch-owners.json";
        const explicitConfig = flags.values.has("--config");
        const tsconfig = (flags.values.get("--tsconfig") ?? "tsconfig.json").replace(/\\/gu, "/").replace(/^\.\//u, "");
        const base = flags.values.get("--base");
        if (eslint && (check || advisory || json || base !== undefined)) {
            throw new args_1.UsageError("--eslint cannot be combined with --check, --advisory, --json, or --base.");
        }
        if (rev !== undefined && !check && !eslint && !advisory) {
            throw new args_1.UsageError("--rev is read-only; pass --check, --eslint, or --advisory.");
        }
        const snapshot = captureSnapshot(dir, rev, repo);
        const loaded = loadManifest(snapshot, dir, rev, repo, configPath, explicitConfig);
        const manifest = (0, rules_1.parseOwnersManifest)(loaded.text, loaded.label);
        if (eslint) {
            process.stdout.write((0, rules_1.emitEslintOwnersConfig)(manifest));
            return 0;
        }
        const facts = collectOwnerFacts(snapshot, tsconfig);
        const verifications = (0, rules_1.verifyOwners)(facts, manifest);
        const active = new Set((0, rules_1.governedFolders)(manifest));
        const managed = (0, rules_1.managedArchLensFolders)(snapshot.files);
        const skippedGuides = snapshot.uncaptured
            .filter((entry) => entry.reason !== "not-selected" && entry.reason !== "dependency-or-vcs-directory")
            .map((entry) => (0, owners_fs_1.archLensFolder)(entry.path))
            .filter((folder) => folder !== undefined);
        const folders = [...new Set([...active, ...managed, ...skippedGuides])].sort();
        const drift = [];
        const written = [];
        const unsafe = [];
        const planned = [];
        const root = rev === undefined ? node_path_1.default.resolve(dir) : undefined;
        for (const folder of folders) {
            const relative = (0, owners_fs_1.archLensRelative)(folder);
            const unsafeReason = (0, owners_fs_1.checkUnsafeGuideTarget)(root, folder, relative, snapshot);
            if (unsafeReason !== undefined) {
                unsafe.push(unsafeReason);
                continue;
            }
            const existing = snapshot.files[relative];
            let next;
            try {
                next = active.has(folder)
                    ? (0, rules_1.syncArchLensDocument)(existing, (0, rules_1.renderOwnersSection)(folder, verifications), folder)
                    : existing === undefined ? undefined : (0, rules_1.removeOwnersSection)(existing, relative);
            }
            catch (error) {
                unsafe.push(error.message);
                continue;
            }
            if (next !== undefined && existing !== next) {
                if (check)
                    drift.push(relative);
                else if (!advisory)
                    planned.push({ folder, relative, existing, next });
            }
        }
        if (!check && !advisory && unsafe.length === 0) {
            for (const item of planned) {
                try {
                    (0, owners_fs_1.writeGuideAtomically)(root, item.folder, item.relative, item.existing, item.next);
                    written.push(item.relative);
                }
                catch (error) {
                    unsafe.push(error.message);
                }
            }
        }
        const changedFiles = advisory ? readChangedFiles(rev === undefined ? dir : repo, base, rev) : undefined;
        const advisoryFindings = advisory
            ? [
                ...(0, rules_1.scopedBypassFindings)(manifest, facts, { changedFiles, verifications }),
                ...(0, rules_1.testOnlyExportFindings)(facts, { changedFiles }),
            ]
            : [];
        const advisoryGaps = advisory
            ? verifications.flatMap((item) => item.issues.filter((issue) => issue.kind !== "stale-allowlist").map((issue) => ({ detail: `${issue.id}: ${issue.message}` })))
            : [];
        const limits = dedupeLimits([...(facts.limits ?? []), ...unsafe.map((detail) => ({ detail })), ...advisoryGaps]);
        const incomplete = limits.length > 0;
        const issueCount = verifications.reduce((sum, item) => sum + item.issues.length, 0);
        if (json) {
            process.stdout.write(`${JSON.stringify({ manifestSource: loaded.source, verifications, drift, written, unsafe, advisory: advisoryFindings, incomplete, limits }, null, 2)}\n`);
        }
        else {
            if (rev !== undefined)
                process.stderr.write(`manifest: ${loaded.source}\n`);
            const printedUnsafe = !advisory || check;
            if (printedUnsafe)
                printVerification(verifications, drift, unsafe);
            const unsafeSet = new Set(printedUnsafe ? unsafe : []);
            for (const limit of limits) {
                if (!unsafeSet.has(limit.detail))
                    process.stderr.write(`INCOMPLETE: ${limit.detail}\n`);
            }
            for (const file of written)
                process.stdout.write(`wrote ${file}\n`);
            for (const item of advisoryFindings)
                process.stdout.write(`${formatFinding(item)}\n`);
            if (advisory && advisoryFindings.length === 0) {
                process.stdout.write(incomplete
                    ? `advisory: 0 findings (incomplete: ${limits.map((l) => l.detail).join("; ")})\n`
                    : "advisory: 0 findings\n");
            }
        }
        if (unsafe.length > 0 && (!advisory || check))
            return 1;
        return advisory && !check ? 0 : issueCount > 0 || drift.length > 0 ? 1 : 0;
    }
    catch (error) {
        process.stderr.write(`${error.message}\n${error instanceof args_1.UsageError ? `${USAGE}\n` : ""}`);
        return 2;
    }
};
exports.runOwners = runOwners;
