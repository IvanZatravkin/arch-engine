"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.collectCrateLints = exports.collectWorkspaceLints = void 0;
const LINT_LEVELS = new Set(["allow", "warn", "deny", "forbid"]);
const isTable = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isLintLevel = (value) => typeof value === "string" && LINT_LEVELS.has(value);
const parseLintEntry = (raw, file, line, label, limits) => {
    if (typeof raw === "string") {
        if (isLintLevel(raw))
            return { level: raw };
        limits.push({ file, line, kind: "parse-error", detail: `${label} has invalid lint level "${raw}"` });
        return undefined;
    }
    if (!isTable(raw)) {
        limits.push({ file, line, kind: "parse-error", detail: `${label} must be a lint level string or table` });
        return undefined;
    }
    if (!isLintLevel(raw.level)) {
        limits.push({ file, line, kind: "parse-error", detail: `${label} has invalid or missing lint level` });
        return undefined;
    }
    if (raw.priority !== undefined && (typeof raw.priority !== "number" || !Number.isFinite(raw.priority))) {
        limits.push({ file, line, kind: "parse-error", detail: `${label} has non-numeric lint priority` });
        return undefined;
    }
    return { level: raw.level, ...(raw.priority === undefined ? {} : { priority: raw.priority }) };
};
const collectToolEntries = (scope, crateId, manifest, prefix, rawTool, emitted, limits) => {
    const tool = prefix[prefix.length - 1];
    for (const [lint, rawEntry] of Object.entries(rawTool)) {
        if (scope === "crate" && lint === "workspace")
            continue;
        const line = manifest.lineOf([...prefix, lint]) ?? manifest.lineOf(prefix) ?? manifest.lineOf(prefix.slice(0, -1)) ?? 1;
        const parsed = parseLintEntry(rawEntry, manifest.file, line, `[${[...prefix, lint].join(".")}]`, limits);
        if (parsed === undefined)
            continue;
        emitted.set(`${tool}\0${lint}`, {
            scope, ...(crateId === undefined ? {} : { crate: crateId }), manifest: manifest.file, line,
            tool, lint, level: parsed.level, inherited: false,
            ...(parsed.priority === undefined ? {} : { priority: parsed.priority }),
        });
    }
};
const collectWorkspaceLints = (root, limits) => {
    const empty = { lints: [], hasTable: false, tools: new Set() };
    const workspace = root !== undefined && isTable(root.doc.workspace) ? root.doc.workspace : undefined;
    if (root === undefined || workspace?.lints === undefined)
        return empty;
    if (!isTable(workspace.lints)) {
        limits.push({ file: root.file, line: root.lineOf(["workspace", "lints"]) ?? 1, kind: "parse-error", detail: "[workspace.lints] must be a table" });
        return empty;
    }
    const emitted = new Map();
    const tools = new Set();
    for (const [tool, rawTool] of Object.entries(workspace.lints)) {
        if (!isTable(rawTool)) {
            const line = root.lineOf(["workspace", "lints", tool]) ?? root.lineOf(["workspace", "lints"]) ?? 1;
            limits.push({ file: root.file, line, kind: "parse-error", detail: `[workspace.lints.${tool}] must be a table` });
            continue;
        }
        tools.add(tool);
        collectToolEntries("workspace", undefined, root, ["workspace", "lints", tool], rawTool, emitted, limits);
    }
    return { lints: [...emitted.values()], hasTable: true, tools };
};
exports.collectWorkspaceLints = collectWorkspaceLints;
const applyWorkspaceInheritance = (manifest, crateId, prefix, flag, workspace, emitted, limits, toolFilter) => {
    const line = manifest.lineOf([...prefix, "workspace"]) ?? manifest.lineOf(prefix) ?? manifest.lineOf(["lints"]) ?? 1;
    const label = `[${prefix.join(".")}]`;
    if (flag !== true) {
        limits.push({ file: manifest.file, line, kind: "parse-error", detail: `${label}.workspace must be true` });
        return false;
    }
    const missing = !workspace.hasTable || (toolFilter !== undefined && !workspace.tools.has(toolFilter));
    if (missing) {
        const target = toolFilter === undefined ? "[workspace.lints]" : `[workspace.lints.${toolFilter}]`;
        limits.push({ file: manifest.file, line, kind: "not-collected", detail: `${label} inherits from ${target}, which is missing or uncaptured` });
        return true;
    }
    for (const wl of workspace.lints) {
        if (toolFilter !== undefined && wl.tool !== toolFilter)
            continue;
        emitted.set(`${wl.tool}\0${wl.lint}`, {
            scope: "crate", crate: crateId, manifest: manifest.file, line, tool: wl.tool, lint: wl.lint,
            level: wl.level, inherited: true, ...(wl.priority === undefined ? {} : { priority: wl.priority }),
        });
    }
    return true;
};
const collectCrateLints = (manifest, crateId, workspace, limits) => {
    if (manifest.doc.lints === undefined)
        return { lints: [], hasLints: false, lintsInherited: false };
    if (!isTable(manifest.doc.lints)) {
        limits.push({ file: manifest.file, line: manifest.lineOf(["lints"]) ?? 1, kind: "parse-error", detail: "[lints] must be a table" });
        return { lints: [], hasLints: false, lintsInherited: false };
    }
    const lintsDoc = manifest.doc.lints;
    const emitted = new Map();
    let lintsInherited = false;
    if (lintsDoc.workspace !== undefined) {
        lintsInherited = applyWorkspaceInheritance(manifest, crateId, ["lints"], lintsDoc.workspace, workspace, emitted, limits) || lintsInherited;
    }
    for (const [tool, rawTool] of Object.entries(lintsDoc)) {
        if (tool === "workspace")
            continue;
        if (!isTable(rawTool)) {
            const line = manifest.lineOf(["lints", tool]) ?? manifest.lineOf(["lints"]) ?? 1;
            limits.push({ file: manifest.file, line, kind: "parse-error", detail: `[lints.${tool}] must be a table` });
            continue;
        }
        if (rawTool.workspace !== undefined) {
            lintsInherited = applyWorkspaceInheritance(manifest, crateId, ["lints", tool], rawTool.workspace, workspace, emitted, limits, tool) || lintsInherited;
        }
        collectToolEntries("crate", crateId, manifest, ["lints", tool], rawTool, emitted, limits);
    }
    return { lints: [...emitted.values()], hasLints: emitted.size > 0, lintsInherited };
};
exports.collectCrateLints = collectCrateLints;
