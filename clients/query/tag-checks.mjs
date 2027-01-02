// @feature code-tags-and-map-linking

// The four tag checks, and what each of them could not check.

import { classifyGap, TAG_CHECKS } from './gaps.mjs';
import { suggestNearestTags } from './tags.mjs';
import {
    exportedNames,
    exportKind,
    isBaseSkipped,
    isCallableOrComponent,
    isNonEmptySubset,
    languageForFile,
    valuesForDim,
    wasAtBase,
    wasExportedAtBase,
} from './tag-rules-helpers.mjs';

// @topic code-tag-registry
/** One tally per requested check; a check that was not asked for is null. */
export function createChecks(asked, isDutyExcluded) {
    const tallies = Object.fromEntries(
        TAG_CHECKS.map((name) => [
            name,
            asked[name] ? { checked: 0, excluded: new Set(), notChecked: new Map() } : null,
        ]),
    );
    const leftOutByFolder = new Set();
    // Folders excluded from the duty to tag only: unknown values and feature tags there still count.
    const leftOut = (name, file) =>
        (name === 'missingTopic' || name === 'duplicateHint') && file !== undefined && isDutyExcluded(file);
    const miss = (name, entry) => tallies[name]?.notChecked.set(JSON.stringify(entry), entry);
    const skip = (name, key) => tallies[name]?.excluded.add(key);
    return {
        miss,
        skip,
        checked(name, count) {
            if (tallies[name]) tallies[name].checked = count;
        },
        /** Records a gap against every check it can hide something from. */
        gap(found, prefix = '', affects = found.affects) {
            const { cause, code, file, line, symbol, policy } = found;
            if (policy && file !== undefined) leftOutByFolder.add(file);
            for (const name of affects) {
                if (policy || leftOut(name, file)) skip(name, file ?? cause);
                else
                    miss(name, {
                        cause: `${prefix}${cause}`,
                        ...(code !== undefined ? { code } : {}),
                        ...(file !== undefined ? { file } : {}),
                        ...(line !== undefined ? { line } : {}),
                        ...(symbol !== undefined ? { symbol } : {}),
                    });
            }
        },
        /** Tracked files that arch-engine's own folder rules keep it from reading. */
        leftOutByFolder: () => [...leftOutByFolder].sort(),
        result() {
            return Object.fromEntries(
                TAG_CHECKS.map((name) => {
                    const tally = tallies[name];
                    if (!tally) return [name, null];
                    const notChecked = [...tally.notChecked.values()];
                    return [
                        name,
                        {
                            complete: notChecked.length === 0,
                            checked: tally.checked,
                            excluded: tally.excluded.size,
                            notChecked,
                        },
                    ];
                }),
            );
        },
    };
}

// @topic code-tag-registry
/** Records the head's gaps. `headTagsIncomplete` is true when tags themselves may not have been read. */
export function recordHeadGaps(checks, limits, unmeasured, tagsAnswer) {
    for (const limit of limits) {
        // The base's gaps are recorded with the files they belong to.
        if (limit.kind !== 'incomplete-base') checks.gap(classifyGap(limit));
    }
    for (const row of unmeasured) checks.gap({ cause: `${row.name} not measured`, affects: TAG_CHECKS });
    return (
        tagsAnswer.unmeasured.length > 0 ||
        tagsAnswer.limits.some((limit) => {
            const found = classifyGap(limit);
            return !found.policy && found.affects.includes('untaggedFeature');
        })
    );
}

// @topic code-tag-registry
/** Which files cannot tell new from old, because the base did not give all their declarations. */
export function recordBaseGaps(checks, baseAnswers, limits, isDutyExcluded) {
    let allIncomplete = false;
    const files = new Set();
    const both = ['missingTopic', 'duplicateHint'];
    const record = (found, names = both) => {
        // Neither check reads a file without a duty to tag for what is new.
        if (found.policy || (found.file !== undefined && isDutyExcluded(found.file))) return;
        if (found.file !== undefined) files.add(found.file);
        else allIncomplete = true;
        checks.gap(found, 'Base: ', names);
    };
    for (const answer of baseAnswers) {
        for (const row of answer.unmeasured) record({ cause: `${row.name} not measured` });
        for (const limit of answer.limits) {
            const found = classifyGap(limit);
            const names = both.filter((name) => found.affects.includes(name));
            if (names.length) record(found, names);
        }
    }
    if (allIncomplete || files.size) {
        const scope = allIncomplete ? '' : ` for ${files.size} file(s)`;
        limits.push({
            provider: 'code-tags',
            kind: 'incomplete-base',
            detail: `Base declarations/members query is incomplete${scope}; skipped new-export @topic checks.`,
        });
    }
    return { allIncomplete, files };
}

function makeUnknownError(registry, tag) {
    const isFeature = tag.dimension === 'feature';
    const suggestions = suggestNearestTags(registry, tag.dimension, tag.value, {
        limit: 3,
    });
    const names = suggestions.map((s) => s.id).join(', ');
    const code = isFeature ? 'dangling-feature' : 'unknown-tag';
    const message = isFeature
        ? `Dangling @feature "${tag.value}" at ${tag.file}:${tag.tagLine}; no matching node exists in the project map.${names ? ` Nearest: ${names}.` : ''}`
        : `Unknown @${tag.dimension} "${tag.value}" at ${tag.file}:${tag.tagLine}.${names ? ` Nearest: ${names}.` : ''}`;
    return {
        code,
        file: tag.file,
        line: tag.line,
        tagLine: tag.tagLine,
        dimension: tag.dimension,
        value: tag.value,
        suggestions,
        message,
        ...(tag.symbol !== undefined ? { symbol: tag.symbol } : {}),
    };
}

// @topic code-tag-registry
export function reportTagValues(registry, entrySets, headTags, errors, reportedDangling, featuresOnly) {
    for (const tag of headTags) {
        if (featuresOnly && tag.dimension !== 'feature') continue;
        const known = entrySets[tag.dimension];
        if (!known || known.has(tag.value)) continue;
        const key = `${tag.file}\0${tag.tagLine}\0${tag.value}`;
        if (tag.dimension === 'feature') {
            if (reportedDangling.has(key)) continue;
            reportedDangling.add(key);
        }
        errors.push(makeUnknownError(registry, tag));
    }
}

// @topic code-tag-registry
export function checkRequiredTags(ctx) {
    const {
        registry,
        entrySets,
        headTags,
        headTagsIncomplete,
        headDecls,
        tagIndex,
        baseNames,
        renames,
        baseGaps,
        addedFeatureIds,
    } = ctx;
    const { hasDiff, ignoreMapTypes, isDutyExcluded, checks, errors, reportedDangling, stats } = ctx;
    reportTagValues(registry, entrySets, headTags, errors, reportedDangling, true);
    if (!headTagsIncomplete) {
        for (const entry of registry.dimensions.feature.entries) {
            if (entry.status !== 'done' && !addedFeatureIds?.has(entry.id)) continue;
            if (entry.type && ignoreMapTypes.includes(entry.type)) {
                checks.skip('untaggedFeature', entry.id);
                continue;
            }
            stats.checkedFeatures++;
            if (tagIndex.taggedFeatures.has(entry.id)) continue;
            const status = entry.status ?? 'unknown';
            errors.push({
                code: 'untagged-feature',
                featureId: entry.id,
                status,
                title: entry.title ?? entry.description,
                message: `Feature "${entry.id}" (${status}) has no @feature ${entry.id} tag in code.`,
            });
        }
    }
    if (!hasDiff) return;
    const counts = {
        function: 'newExportedDeclarations',
        other: 'newExportedNonFunctions',
        undecided: 'newExportedUndecided',
    };
    for (const decl of headDecls.flatMap(exportedNames)) {
        const file = decl.location?.file ?? '';
        if (languageForFile(file) === 'unknown' || isBaseSkipped(file, baseGaps)) continue;
        if (renames[file] !== undefined && isBaseSkipped(renames[file], baseGaps)) continue;
        if (wasExportedAtBase(decl, baseNames, renames)) continue;
        const group = exportKind(decl);
        if (isDutyExcluded(file)) {
            if (group !== 'other') checks.skip('missingTopic', `${file}\0${decl.id}\0${decl.publicName}`);
            continue;
        }
        stats[counts[group]]++;
        if (group === 'other') continue;
        const tags = [...(tagIndex.byJoinKey.get(decl.id) ?? []), ...(tagIndex.byFile.get(file) ?? [])];
        const { symbol } = decl;
        const tagged = valuesForDim(tags, 'topic').size > 0;
        if (group === 'undecided') {
            // A topic settles it either way; without one it cannot be told whether a topic is owed.
            if (!tagged) {
                const called = decl.attrs?.initializer === 'call';
                const cause = `Cannot tell whether ${called ? 'what this call returns' : 'this new export'} is a function or component`;
                const code = called ? 'undecided-call' : 'undecided-export';
                checks.gap({
                    cause,
                    code,
                    affects: ['missingTopic'],
                    file,
                    line: decl.location?.line,
                    symbol,
                });
            }
            continue;
        }
        if (tagged) continue;
        const kind = String(decl.subkind ?? 'declaration');
        const line = decl.location?.line ?? 0;
        errors.push({
            code: 'missing-topic',
            file,
            line,
            symbol,
            kind,
            message: `New exported ${kind} "${symbol}" at ${file}:${line} is missing a @topic tag.`,
        });
    }
}

function buildHint(rec, matches, maxMatches, showAll) {
    matches.sort(
        (a, b) =>
            b.match.sharedTopics.length - a.match.sharedTopics.length ||
            (b.match.usingFiles ?? -1) - (a.match.usingFiles ?? -1) ||
            a.match.file.localeCompare(b.match.file) ||
            a.match.line - b.match.line,
    );
    const displayed = matches.slice(0, showAll ? matches.length : Math.max(1, maxMatches)).map((e) => e.match);
    const topicList = [...rec.topics].sort();
    const shown = displayed
        .map(
            (m) =>
                `${m.symbol} (${m.file}:${m.line}${m.usingFiles != null ? `, used by ${m.usingFilesComplete === false ? 'at least ' : ''}${m.usingFiles} files` : ''})`,
        )
        .join(', ');
    const more = matches.length - displayed.length;
    return {
        file: rec.file,
        line: rec.line,
        symbol: rec.symbol,
        topics: topicList,
        matches: displayed,
        totalMatches: matches.length,
        message: `You added ${rec.symbol} [${topicList.join(', ')}]. Already there: ${shown}. Use it, extend it, or say in one sentence why it doesn't fit.${more > 0 ? ` (+${more} more; pass --all to view)` : ''}`,
    };
}

// @topic code-tag-registry
export function collectDuplicateHints(ctx) {
    const {
        headEntities,
        exportByJoinKey,
        tagIndex,
        baseKeys,
        renames,
        baseGaps,
        excludePaths,
        isDutyExcluded,
        checks,
        maxMatches,
        showAll,
        hints,
        stats,
    } = ctx;
    const records = [];
    for (const entity of headEntities) {
        const file = entity.location?.file ?? '';
        if (excludePaths(file) || languageForFile(file) === 'unknown') continue;
        const direct = tagIndex.byJoinKey.get(entity.id) ?? [];
        const fileTags = tagIndex.byFile.get(file) ?? [];
        const directTopics = valuesForDim(direct, 'topic');
        const exportInfo = exportByJoinKey.get(entity.id);
        records.push({
            decl: entity,
            file,
            line: entity.location?.line ?? 0,
            symbol: entity.qualifiedName || entity.name || '',
            language: direct[0]?.language ?? languageForFile(file),
            topics: directTopics.size ? directTopics : valuesForDim(fileTags, 'topic'),
            features: valuesForDim([...direct, ...fileTags], 'feature'),
            usingFiles: typeof exportInfo?.attrs?.usingFiles === 'number' ? exportInfo.attrs.usingFiles : undefined,
            usingFilesComplete: exportInfo?.attrs?.usingFilesComplete !== false,
            isNew: !isBaseSkipped(file, baseGaps) && !wasAtBase(entity, baseKeys, renames),
        });
    }
    const existing = records.filter(
        (rec) => !rec.isNew && rec.topics.size > 0 && isCallableOrComponent(rec.decl, false),
    );
    for (const rec of records) {
        if (!rec.isNew || !rec.topics.size || !isCallableOrComponent(rec.decl, false)) continue;
        if (isDutyExcluded(rec.file)) {
            checks.skip('duplicateHint', `${rec.file}\0${rec.decl.id}`);
            continue;
        }
        stats.duplicateCandidates++;
        const matches = [];
        for (const cand of existing) {
            if (cand.language !== rec.language || cand.decl.id === rec.decl.id) continue;
            const sharedTopics = [...rec.topics].filter((t) => cand.topics.has(t)).sort();
            if (!sharedTopics.length) continue;
            const match = {
                file: cand.file,
                line: cand.line,
                symbol: cand.symbol,
                language: cand.language,
                sharedTopics,
            };
            if (cand.usingFiles !== undefined) {
                match.usingFiles = cand.usingFiles;
                if (!cand.usingFilesComplete) match.usingFilesComplete = false;
            }
            matches.push({ match, features: cand.features });
        }
        if (!matches.length) continue;
        if (rec.features.size > 0 && matches.every((e) => isNonEmptySubset(e.features, rec.features))) continue;
        hints.push(buildHint(rec, matches, maxMatches, showAll));
    }
}
