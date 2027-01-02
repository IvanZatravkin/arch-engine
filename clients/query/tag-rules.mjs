// @feature code-tags-and-map-linking

import { query } from './builder.mjs';
import { run } from './run.mjs';
import { summarizeGaps, unparsedShaders } from './gaps.mjs';
import {
    assertSameSnapshot,
    CODE_FILE_GLOBS,
    loadTagRegistry,
    mapGlobs,
    parseMapTexts,
    tagView,
    toCodeTagRow,
} from './tags.mjs';
import {
    buildTagIndex,
    defaultExcludePaths,
    entityKey,
    exportedNameKeys,
    languageForFile,
} from './tag-rules-helpers.mjs';
import {
    checkRequiredTags,
    collectDuplicateHints,
    createChecks,
    recordBaseGaps,
    recordHeadGaps,
    reportTagValues,
} from './tag-checks.mjs';

// WGSL has no member facts: asking for them reports a gap that no repository with a shader could close.
const MEMBER_FILE_GLOBS = CODE_FILE_GLOBS.filter((glob) => glob !== '**/*.wgsl');

function folderMatcher(folders) {
    if (!Array.isArray(folders)) throw new TypeError('excludeFolders must be an array of repository folders.');
    const clean = folders.map((folder) => {
        const path =
            typeof folder === 'string'
                ? folder
                      .replace(/\\/g, '/')
                      .replace(/^(\.\/)+/, '')
                      .replace(/\/+$/, '')
                : '';
        if (!path || path === '.' || path.startsWith('/') || path.split('/').includes('..'))
            throw new TypeError(
                `excludeFolders entry ${JSON.stringify(folder)} is not a folder inside the repository.`,
            );
        return path;
    });
    return (file) => clean.some((folder) => file === folder || file.startsWith(`${folder}/`));
}

// The features the base's map did not have; null, with a limit, when that map cannot be read.
function addedFeatures(registry, baseReply, limits) {
    try {
        const old = new Set(parseMapTexts(baseReply.texts, registry.mapDir).entries.map((entry) => entry.id));
        return new Set(registry.dimensions.feature.entries.map((e) => e.id).filter((id) => !old.has(id)));
    } catch (error) {
        limits.push({
            provider: 'code-tags',
            kind: 'base-map-unavailable',
            detail: `Project map at base revision ${baseReply.snapshot}: ${error.message}`,
        });
        return null;
    }
}

function loadBaseState(repo, base, mapDir, captureOptions, runOpts) {
    return run(
        { repo, head: base, texts: mapGlobs(mapDir), ...captureOptions },
        [
            { id: 'baseDecls', query: query().files(CODE_FILE_GLOBS).declarations() },
            { id: 'baseMembers', query: query().files(MEMBER_FILE_GLOBS).members() },
        ],
        runOpts,
    );
}

function loadHeadState(repo, head, captureOptions, runOpts) {
    return run(
        { repo, head, ...captureOptions },
        [
            { id: 'tags', query: query().extensions({ kind: 'code-tag' }) },
            { id: 'decls', query: query().files(CODE_FILE_GLOBS).declarations() },
            { id: 'members', query: query().files(MEMBER_FILE_GLOBS).members() },
            { id: 'exports', query: query().extensions({ kind: 'export-index' }) },
        ],
        runOpts,
    );
}

const tagRows = (answer) =>
    answer.items.map((item) => {
        const row = toCodeTagRow(item);
        return { ...row, language: item.attrs?.language ?? languageForFile(row.file), line: row.location?.line ?? 0 };
    });

function countTagged(headTags) {
    const attached = headTags.filter((tag) => tag.targetKind !== 'unattached');
    const declared = attached.filter((tag) => tag.targetKind !== 'file' && tag.joinKey);
    return {
        taggedFiles: new Set(attached.map((tag) => tag.file)).size,
        taggedDeclarations: new Set(declared.map((tag) => tag.joinKey)).size,
    };
}

// The tag list and map first, then head and base at the same time.
async function readStates(options, enabled, runOpts) {
    const { repo, head, base, project, tagsFile, mapDir } = options;
    const registry = await loadTagRegistry({ repo, head, tagsFile, mapDir, ...runOpts });
    const extraCap = registry.extraDimensions.length ? { tagDimensions: registry.extraDimensions } : {};
    const captureOptions = { ...(project !== undefined ? { project } : {}), ...extraCap };
    const hasDiff = Boolean(base && base !== head) && (enabled.requireTags || enabled.duplicateHint);
    const [headReply, baseReply] = await Promise.all([
        loadHeadState(repo, head, hasDiff ? { ...captureOptions, renamesFrom: base } : captureOptions, runOpts),
        hasDiff ? loadBaseState(repo, base, registry.mapDir, captureOptions, runOpts) : undefined,
    ]);
    assertSameSnapshot(registry, headReply);
    return { registry, headReply, baseReply, hasDiff };
}

function readCheckOptions(options) {
    const {
        base,
        binary,
        build,
        rules = {},
        maxMatches = 3,
        showAll = false,
        ignoreMapTypes = ['process'],
        excludePaths = defaultExcludePaths,
        excludeFolders = [],
    } = options;
    if (typeof base === 'string' && base.startsWith(':'))
        throw new Error('base must be a commit; :staged and :working are only valid as head.');
    const inExcludedFolder = folderMatcher(excludeFolders);
    return {
        base,
        enabled: {
            unknownValues: rules.unknownValues ?? true,
            requireTags: rules.requireTags ?? true,
            duplicateHint: rules.duplicateHint ?? false,
        },
        maxMatches,
        showAll,
        ignoreMapTypes,
        excludePaths,
        isDutyExcluded: (file) => excludePaths(file) || inExcludedFolder(file),
        runOpts: { ...(binary !== undefined ? { binary } : {}), ...(build !== undefined ? { build } : {}) },
    };
}

// @topic query-engine-evaluation
export async function checkTagRules(options) {
    const {
        base,
        enabled,
        maxMatches,
        showAll,
        ignoreMapTypes,
        excludePaths,
        isDutyExcluded,
        runOpts,
    } = readCheckOptions(options);
    const { registry, headReply, baseReply, hasDiff } = await readStates(options, enabled, runOpts);
    const [tagsAnswer, declsAnswer, membersAnswer, exportsAnswer] = headReply.results;
    const baseAnswers = baseReply?.results ?? [];
    const headTags = tagRows(tagsAnswer);
    const answers = [...headReply.results, ...baseAnswers];
    const limits = [
        ...registry.warnings.map((detail) => ({ provider: 'code-tags', kind: 'map-warning', detail })),
        ...headReply.results.flatMap((answer) => answer.limits),
    ];
    const checks = createChecks(
        {
            unknownValues: enabled.unknownValues,
            missingTopic: enabled.requireTags && Boolean(base),
            untaggedFeature: enabled.requireTags,
            duplicateHint: enabled.duplicateHint && Boolean(base),
        },
        isDutyExcluded,
    );
    const errors = [];
    const hints = [];
    const reportedDangling = new Set();
    const stats = {
        totalTags: headTags.length,
        ...countTagged(headTags),
        newExportedDeclarations: 0,
        newExportedNonFunctions: 0,
        newExportedUndecided: 0,
        checkedFeatures: 0,
        duplicateCandidates: 0,
    };
    const addedFeatureIds = hasDiff && enabled.requireTags ? addedFeatures(registry, baseReply, limits) : new Set();
    const headTagsIncomplete = recordHeadGaps(
        checks,
        limits,
        headReply.results.flatMap((answer) => answer.unmeasured),
        tagsAnswer,
    );
    limits.push(...baseAnswers.flatMap((answer) => answer.limits));
    const baseGaps = recordBaseGaps(checks, baseAnswers, limits, isDutyExcluded);
    const unmeasured = answers.flatMap((answer) => answer.unmeasured);
    const baseItems = baseAnswers.flatMap((answer) => answer.items);
    const baseKeys = new Set(baseItems.map(entityKey));
    const entrySets = Object.fromEntries(
        Object.entries(registry.dimensions).map(([dim, def]) => [dim, new Set(def.entries.map((e) => e.id))]),
    );
    const tagIndex = buildTagIndex(headTags, unparsedShaders(limits));
    const exportByJoinKey = new Map(
        exportsAnswer.items.filter((i) => typeof i.attrs?.joinKey === 'string').map((i) => [i.attrs.joinKey, i]),
    );
    const renames = headReply.renames ?? {};
    const shared = { tagIndex, baseKeys, renames, baseGaps, isDutyExcluded, checks, stats };
    if (enabled.unknownValues) reportTagValues(registry, entrySets, headTags, errors, reportedDangling, false);
    if (enabled.requireTags) {
        checkRequiredTags({
            ...shared,
            baseNames: exportedNameKeys(baseItems),
            registry,
            entrySets,
            headTags,
            headTagsIncomplete,
            headDecls: declsAnswer.items,
            addedFeatureIds,
            hasDiff,
            ignoreMapTypes,
            errors,
            reportedDangling,
        });
    }
    if (enabled.duplicateHint && hasDiff) {
        collectDuplicateHints({
            ...shared,
            headEntities: [...declsAnswer.items, ...membersAnswer.items],
            exportByJoinKey,
            excludePaths,
            maxMatches,
            showAll,
            hints,
        });
    }
    checks.checked('unknownValues', stats.totalTags);
    checks.checked('missingTopic', stats.newExportedDeclarations);
    checks.checked('untaggedFeature', stats.checkedFeatures);
    checks.checked('duplicateHint', stats.duplicateCandidates);
    const done = checks.result();
    const complete = Object.values(done).every((check) => check === null || check.complete);
    return {
        status: errors.length > 0 ? 'violation' : complete ? 'clean' : 'unknown',
        snapshot: headReply.snapshot,
        state: headReply.state,
        errors,
        hints,
        tags: tagView(registry, headReply.snapshot, tagsAnswer),
        checks: done,
        gaps: summarizeGaps(limits, unmeasured),
        leftOutByFolder: checks.leftOutByFolder(),
        limits,
        unmeasured,
        stats,
        ...(registry.configured === false
            ? { note: 'No tags file or project map was found; nothing is set up.' }
            : {}),
    };
}
