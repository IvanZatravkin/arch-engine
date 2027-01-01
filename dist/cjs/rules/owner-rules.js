"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.emitEslintOwnersConfig = exports.eslintOwnersConfig = exports.testOnlyExportFindings = exports.scopedBypassFindings = void 0;
/** Purpose: Build fact-backed advisory scoped-bypass and test-only-export findings, and emit ESLint flat-config snippets from `arch-owners.json`. */
const core_1 = require("../core");
const owners_1 = require("./owners");
const scopedBypassFindings = (manifest, facts, options = {}) => {
    const evidence = facts.evidence;
    if (evidence === undefined)
        return [];
    const byId = new Map((options.verifications ?? []).map((item) => [item.declaration.id, item]));
    const changed = options.changedFiles === undefined ? undefined : new Set(options.changedFiles);
    const grouped = new Map();
    const record = (entry, file, line, column, key, label) => {
        const example = byId.get(entry.id)?.example;
        const hint = `${entry.owner.export}() from ${entry.owner.file}${example === undefined ? "" : ` (example: ${example.file}:${String(example.line)})`}`;
        const siteKey = `${file}\0${String(line)}\0${String(column)}\0${key}`;
        const existing = grouped.get(siteKey) ?? {
            file, line, column, label,
            ids: new Set(), owners: new Set(), whys: new Set(), hints: new Set(),
        };
        existing.ids.add(entry.id);
        existing.owners.add(`${entry.owner.export}()`);
        existing.whys.add(entry.why);
        existing.hints.add(hint);
        grouped.set(siteKey, existing);
    };
    for (const entry of manifest.owners) {
        const allowed = new Set([entry.owner.file, ...entry.allowlist.map((item) => item.file)]);
        const resolved = (0, owners_1.resolveReplacedTargets)(evidence, entry);
        for (const site of evidence.symbolSites) {
            if (site.kind !== "call" && site.kind !== "construct")
                continue;
            if (site.target === undefined || site.reason !== undefined)
                continue;
            const key = (0, owners_1.declKey)(site.target);
            if (!resolved.targetKeys.has(key))
                continue;
            const file = site.span.file;
            if ((changed !== undefined && !changed.has(file)) || allowed.has(file) || !(0, owners_1.matchesOwnerScope)(file, entry))
                continue;
            record(entry, file, site.span.line, site.span.column, key, resolved.targetLabels.get(key) ?? site.target.qualifiedName);
        }
        if (resolved.importSpecifiers.size === 0)
            continue;
        for (const site of evidence.moduleSites) {
            if (site.kind !== "import" && site.kind !== "reexport")
                continue;
            if (site.specifier === undefined || !resolved.importSpecifiers.has(site.specifier))
                continue;
            const file = site.span.file;
            if ((changed !== undefined && !changed.has(file)) || allowed.has(file) || !(0, owners_1.matchesOwnerScope)(file, entry))
                continue;
            record(entry, file, site.span.line, site.span.column, `import\0${site.specifier}`, site.specifier);
        }
    }
    return [...grouped.values()]
        .sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column)
        .map((hit) => (0, core_1.finding)(`scoped-bypass:${[...hit.ids].join("+")}`, hit.file, `Direct call to ${hit.label}() bypasses ${[...hit.owners].join(" / ")}.`, [...hit.whys].join(" "), `Use ${[...hit.hints].join(" or ")}, or add this file to the allowlist with a reason.`, hit.line, hit.column));
};
exports.scopedBypassFindings = scopedBypassFindings;
const defaultIsEntry = (filePath) => /^src\/[^/]+\/index\.[cm]?[jt]s$/u.test(filePath) || filePath === "src/core/index.ts";
const defaultIsExcludedProd = (filePath) => filePath.startsWith("src/testing/");
const testOnlyExportFindings = (facts, options = {}) => {
    const evidence = facts.evidence;
    if (evidence === undefined)
        return [];
    const isEntry = options.isEntry ?? defaultIsEntry;
    const isExcludedProd = options.isExcludedProd ?? defaultIsExcludedProd;
    const changed = options.changedFiles === undefined ? undefined : new Set(options.changedFiles);
    const prodReferenced = new Set();
    const testReferenced = new Map();
    for (const mod of evidence.modules) {
        if ((0, owners_1.isTestOrStoryFile)(mod.file) || (0, owners_1.isDeclarationFile)(mod.file) || (0, owners_1.isBuildOutputFile)(mod.file))
            continue;
        for (const exp of mod.exports) {
            if (exp.target !== undefined && exp.target.file !== mod.file)
                prodReferenced.add((0, owners_1.declKey)(exp.target));
        }
    }
    for (const site of evidence.symbolSites) {
        if (site.target === undefined)
            continue;
        const key = (0, owners_1.declKey)(site.target);
        const file = site.span.file;
        if ((0, owners_1.isTestOrStoryFile)(file)) {
            const files = testReferenced.get(key) ?? new Set();
            files.add(file);
            testReferenced.set(key, files);
            continue;
        }
        if ((0, owners_1.isDeclarationFile)(file) || (0, owners_1.isBuildOutputFile)(file) || isExcludedProd(file))
            continue;
        if (site.owner !== undefined && (0, owners_1.declKey)(site.owner) === key)
            continue;
        prodReferenced.add(key);
    }
    const findings = [];
    const sortedModules = [...evidence.modules].sort((a, b) => a.file.localeCompare(b.file));
    for (const mod of sortedModules) {
        if (!mod.file.startsWith("src/") || (0, owners_1.isTestOrStoryFile)(mod.file) || (0, owners_1.isDeclarationFile)(mod.file) || (0, owners_1.isBuildOutputFile)(mod.file))
            continue;
        if (isExcludedProd(mod.file) || isEntry(mod.file))
            continue;
        if (changed !== undefined && !changed.has(mod.file))
            continue;
        const seen = new Set();
        for (const exp of mod.exports) {
            if (exp.typeOnly || exp.target === undefined || exp.target.file !== mod.file)
                continue;
            const key = (0, owners_1.declKey)(exp.target);
            if (seen.has(key))
                continue;
            seen.add(key);
            if (prodReferenced.has(key))
                continue;
            const testHits = [...(testReferenced.get(key) ?? [])].sort();
            if (testHits.length === 0)
                continue;
            findings.push((0, core_1.finding)("test-only-export", mod.file, `Export \`${exp.name}\` has no resolved production reference in the captured tree; only tests or stories reference it (${String(testHits.length)} file(s), e.g. ${testHits[0]}).`, "Tests can keep retired code looking alive after production callers move on, though uncaptured or dynamic callers are not visible here.", `Check external, dynamic, or uncaptured callers first; if unused in production, remove \`${exp.name}\` and migrate its tests, or keep it as an intentional contract.`, exp.location?.line ?? 1, exp.location?.column ?? 1));
        }
    }
    return findings;
};
exports.testOnlyExportFindings = testOnlyExportFindings;
const selectorForCall = (call) => {
    const parts = call.split(".");
    if (parts.length === 2) {
        const [objectName, propertyName] = parts;
        return `CallExpression[callee.type="MemberExpression"][callee.object.name="${objectName}"][callee.property.name="${propertyName}"]`;
    }
    return `CallExpression[callee.type="Identifier"][callee.name="${call}"]`;
};
const groupKey = (entry, ignores) => JSON.stringify({ files: [...entry.scope].sort(), ignores: [...ignores].sort() });
/** Emit ESLint flat-config overrides (`no-restricted-syntax` / `no-restricted-imports`), merging overlapping scopes so rules do not clobber each other. */
const eslintOwnersConfig = (manifest) => {
    const groups = new Map();
    for (const entry of manifest.owners) {
        const ignores = [
            entry.owner.file,
            ...entry.allowlist.map((item) => item.file),
            "**/*.test.*", "**/*.spec.*", "**/*.stories.*", "**/*.fixture.*",
            ...(entry.exclude ?? []),
        ];
        const key = groupKey(entry, ignores);
        let group = groups.get(key);
        if (group === undefined) {
            group = {
                files: [...entry.scope],
                ignores: [...new Set(ignores)],
                syntax: new Map(),
                imports: new Map(),
            };
            groups.set(key, group);
        }
        for (const call of entry.replaces) {
            const bucket = (0, owners_1.isImportSpecifier)(call) ? group.imports : group.syntax;
            const existing = bucket.get(call) ?? { owners: new Set(), files: new Set(), whys: new Set() };
            existing.owners.add(entry.owner.export);
            existing.files.add(entry.owner.file);
            existing.whys.add(entry.why);
            bucket.set(call, existing);
        }
    }
    const blocks = [];
    for (const group of groups.values()) {
        const rules = {};
        if (group.syntax.size > 0) {
            rules["no-restricted-syntax"] = ["warn", ...[...group.syntax.entries()].map(([call, info]) => ({
                    selector: selectorForCall(call),
                    message: `Use ${[...info.owners].join(" / ")} (${[...info.files].join(", ")}) instead of ${call}(). ${[...info.whys].join(" ")}`,
                }))];
        }
        if (group.imports.size > 0) {
            rules["no-restricted-imports"] = ["warn", {
                    paths: [...group.imports.entries()].map(([name, info]) => ({
                        name,
                        message: `Use ${[...info.owners].join(" / ")} (${[...info.files].join(", ")}) instead of ${name}. ${[...info.whys].join(" ")}`,
                    })),
                }];
        }
        blocks.push({ files: group.files, ignores: group.ignores, rules });
    }
    return blocks;
};
exports.eslintOwnersConfig = eslintOwnersConfig;
const emitEslintOwnersConfig = (manifest) => "// Generated by `arch-engine owners --eslint` from arch-owners.json.\n" +
    "// Matches syntax only: selectors hard-code receiver/function names and can miss aliased receivers.\n" +
    "// Include outside `--max-warnings 0` gates if you want non-blocking advisory warnings.\n" +
    `module.exports = ${JSON.stringify((0, exports.eslintOwnersConfig)(manifest), null, 2)};\n`;
exports.emitEslintOwnersConfig = emitEslintOwnersConfig;
