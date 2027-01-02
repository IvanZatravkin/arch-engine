// @feature code-tags-and-map-linking

// What each gap in a reply can hide from the tag checks. A gap this table does not name can hide anything.

// @topic code-tag-registry
export const TAG_CHECKS = Object.freeze(['unknownValues', 'missingTopic', 'untaggedFeature', 'duplicateHint']);

// Gaps about what code imports, calls or uses. No tag check reads these relations.
const RELATION_KINDS = new Set([
    'unresolved-import',
    'unresolved-use',
    'unresolved-call',
    'cross-owner-imports',
    'dependency-types-off',
    'list-entry',
    'value-export',
]);

// Providers of languages that carry no code tags and are not among the checked files.
const UNTAGGED_PROVIDERS = new Set(
    'c cpp csharp dart elixir go haskell java kotlin lua ocaml perl php r ruby scala shell sql swift yaml zig'.split(
        ' ',
    ),
);

// node_modules and .git are always excluded; build, dist and coverage only before src.
const NEVER_CAPTURED = (file) => {
    let sourceSeen = false;
    for (const folder of String(file).split('/')) {
        if (folder === 'node_modules' || folder === '.git') return true;
        if (folder === 'src') sourceSeen = true;
        else if (!sourceSeen && ['coverage', 'build', 'dist'].includes(folder)) return true;
    }
    return false;
};

const UNCAPTURED_TAGS_RE = /^Uncaptured (?:source file|folder) (.+) \(([^()]+)\); code tags were not read\.$/;
const UNCAPTURED_RE = /was not captured \(([^()]+)\); its facts are missing$/;
// Only a shader's parse gives these; its comments, and so its tags, are still read.
const UNPARSED_SHADER_RE =
    /^(?:wgsl provider \S+ for (.+?): )?Naga IR \S+ (?:could not parse source|is not collected for unlowered WESL): /;
const MALFORMED_TAG_RE = /^Malformed @\S+ tag at (.+?):(\d+): /;
const PROVIDER_FORWARD_RE = /^\S+ provider (?:parse-error|not-collected) for (.+?): /;

const gap = (cause, affects, extra = {}) => ({ cause, affects, ...extra });

function unread(file, reason, line) {
    const policy = reason === 'not-selected' && NEVER_CAPTURED(file ?? '');
    return gap(`Source file not read (${reason})`, TAG_CHECKS, { file, line, ...(policy ? { policy } : {}) });
}

// Causes group rows, so the file and position of one row are taken out of its text.
function generalCause(detail, file) {
    const text = file ? detail.split(file).join('<file>') : detail;
    return text.replace(/:\d+(:\d+)?/g, '').replace(/\(step \d+, [^)]*\)/g, '');
}

// Gaps of the tag collector itself; an unrecognised message can hide anything.
function classifyTagGap(detail, file, line) {
    let match = UNCAPTURED_TAGS_RE.exec(detail);
    if (match) return unread(match[1], match[2]);
    match = MALFORMED_TAG_RE.exec(detail);
    if (match)
        return gap('Malformed tag, not read', ['unknownValues', 'duplicateHint'], {
            file: match[1],
            line: Number(match[2]),
        });
    // No tag check reads files of such a language.
    if (/^Code tags in \S.* files are not read: \d+\.$/.test(detail))
        return gap('Language whose code tags are not read', []);
    // The tag itself is reported and validated; it only covers nothing.
    if (/^(Unattached|File-level) @/.test(detail)) return gap('Tag attached to no declaration', []);
    if (detail.startsWith('Ignored reserved tag dimension'))
        return gap('Reserved tag dimension ignored', ['unknownValues']);
    match = PROVIDER_FORWARD_RE.exec(detail);
    const at = match?.[1] ?? file;
    return gap(generalCause(detail, at), TAG_CHECKS, { file: at, line });
}

// @topic code-tag-registry
/**
 * `affects` names the tag checks the gap keeps from being complete; `policy` marks a file left out by
 * arch-engine's own selection rules.
 */
export function classifyGap(limit) {
    const { kind, provider = '', relation } = limit;
    const detail = typeof limit.detail === 'string' ? limit.detail : '';
    const file = limit.location?.file || limit.targetFile || undefined;
    const line = limit.location?.line || undefined;
    if (kind === 'map-warning') return gap('Project map entry skipped', ['untaggedFeature'], { file });
    if (kind === 'map-read-error' || kind === 'map-parse-error')
        return gap('Project map file not read', ['untaggedFeature'], { file });
    if (kind === 'base-map-unavailable') return gap('Base project map not read', ['untaggedFeature']);
    if (RELATION_KINDS.has(kind))
        return gap(
            kind === 'unresolved-import' ? `Unresolved import (${limit.reason ?? 'unknown reason'})` : kind,
            [],
            { file, line },
        );
    if (relation === 'imports' || relation === 'symbols' || detail.startsWith('WESL import target'))
        return gap('Import or symbol facts missing', [], { file, line });
    if (UNTAGGED_PROVIDERS.has(provider)) return gap(`Gap in ${provider} code, which has no tags`, [], { file, line });
    const shader = UNPARSED_SHADER_RE.exec(detail);
    // A shader exports nothing, so only the duplicate hint needs its functions.
    if (shader)
        return gap('Shader not parsed', ['duplicateHint'], { file: shader[1] ?? file, line, unparsedShader: true });
    if (provider === 'export-discovery' && /^Exports in .+ files are not listed: \d+\.$/.test(detail))
        return gap('Language whose exports are not listed', []);
    // Export rows only feed the "used by" counts and the duplicate hint.
    if (provider === 'export-discovery') return gap('Export usage incomplete', ['duplicateHint'], { file, line });
    if (provider === 'code-tags' && kind === 'not-collected') return classifyTagGap(detail, file, line);
    if (kind === 'uncaptured') {
        const reason = UNCAPTURED_RE.exec(detail)?.[1];
        if (reason) return unread(file, reason, line);
    }
    const cause = kind === 'parse-error' ? `Parse error (${provider})` : generalCause(detail, file);
    return gap(cause, TAG_CHECKS, { file, line });
}

// @topic code-tag-registry
export const unparsedShaders = (limits) =>
    new Set(
        limits
            .map(classifyGap)
            .filter((found) => found.unparsedShader)
            .map((found) => found.file),
    );

// @topic code-tag-registry
/** One entry per cause, counting each distinct row once however many questions reported it. */
export function summarizeGaps(limits = [], unmeasured = []) {
    const groups = new Map();
    const add = (cause, kind, count, files, example) => {
        const key = `${kind}\0${cause}`;
        const group = groups.get(key) ?? { cause, kind, count: 0, files: new Set(), example };
        group.count += count;
        for (const file of files) group.files.add(file);
        groups.set(key, group);
    };
    const seen = new Set();
    for (const limit of limits) {
        const key = JSON.stringify([
            limit.provider,
            limit.kind,
            limit.detail,
            limit.location,
            limit.targetFile,
            limit.specifier,
        ]);
        if (seen.has(key)) continue;
        seen.add(key);
        const { cause, file } = classifyGap(limit);
        add(cause, limit.kind, 1, file ? [file] : [], limit.detail);
    }
    for (const row of unmeasured) {
        const cause = `${row.name} not measured`;
        add(cause, 'unmeasured', row.ids.length, [], `${cause} for ${row.ids[0] ?? 'no item'}`);
    }
    return [...groups.values()].map((group) => ({ ...group, files: [...group.files].sort() }));
}
