// @feature code-tags-and-map-linking

import { createRequire } from 'node:module';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { query } from './builder.mjs';
import { run } from './run.mjs';
import { suggestNearestTags } from './tag-suggest.mjs';

export { suggestNearestTags };

const require = createRequire(import.meta.url);
let yamlMod;

function parseYaml(raw) {
    return (yamlMod ??= require('yaml')).parse(raw);
}

export const CODE_FILE_GLOBS = [
    '**/*.ts',
    '**/*.tsx',
    '**/*.mts',
    '**/*.cts',
    '**/*.js',
    '**/*.jsx',
    '**/*.mjs',
    '**/*.cjs',
    '**/*.py',
    '**/*.rs',
    '**/*.wgsl',
];

const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;
const DIM_ID_RE = /^[a-z][a-z0-9-]*$/;
const RESERVED_DIMENSIONS = new Set([
    'feature',
    'topic',
    'features',
    'topics',
    'fileFeatures',
    'fileTopics',
    'tagCount',
    'taggedDeclarations',
    'language',
    'joinKey',
]);

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readYaml(raw, filePath) {
    try {
        return parseYaml(raw);
    } catch (error) {
        throw new Error(`Failed to parse YAML file ${filePath}: ${error.message}`, { cause: error });
    }
}

function assertSlug(value, context) {
    if (typeof value !== 'string' || !SLUG_RE.test(value)) {
        throw new Error(`Invalid slug ${JSON.stringify(value)} in ${context}; expected /^[a-z0-9][a-z0-9-]*$/.`);
    }
}

function assertDimId(value, context) {
    if (value === 'feature') {
        throw new Error(
            `${context} must not define a "feature" dimension; feature IDs and descriptions come straight from the project map.`,
        );
    }
    if (typeof value !== 'string' || RESERVED_DIMENSIONS.has(value)) {
        throw new Error(`Reserved dimension "${value}" in ${context} cannot be defined in tags.yaml.`);
    }
    if (!DIM_ID_RE.test(value)) {
        throw new Error(`Invalid dimension ID ${JSON.stringify(value)} in ${context}; expected /^[a-z][a-z0-9-]*$/.`);
    }
}

function parseEntries(rawList, context) {
    if (!Array.isArray(rawList)) {
        throw new Error(`${context} must be an array of tag entries.`);
    }
    const seen = new Set();
    const entries = [];
    for (let i = 0; i < rawList.length; i++) {
        const raw = rawList[i];
        const where = `${context}[${i}]`;
        if (!isPlainObject(raw)) {
            throw new Error(`${where} must be an object.`);
        }
        assertSlug(raw.id, where);
        if (seen.has(raw.id)) {
            throw new Error(`Duplicate tag ID "${raw.id}" in ${context}.`);
        }
        seen.add(raw.id);
        const entry = {
            id: raw.id,
            description: typeof raw.description === 'string' ? raw.description.trim() : '',
        };
        if (raw.aliases !== undefined) {
            if (!Array.isArray(raw.aliases) || raw.aliases.some((a) => typeof a !== 'string')) {
                throw new Error(`${where}.aliases must be an array of strings.`);
            }
            entry.aliases = raw.aliases.map((a) => a.trim()).filter(Boolean);
        }
        if (raw.example !== undefined) {
            if (typeof raw.example !== 'string') {
                throw new Error(`${where}.example must be a string.`);
            }
            entry.example = raw.example;
        }
        entries.push(entry);
    }
    return entries;
}

function rejectCopiedFeature(doc, tagsFile) {
    if ('feature' in doc || 'features' in doc) {
        throw new Error(
            `${tagsFile} must not define a "feature" dimension; feature IDs and descriptions come straight from the project map.`,
        );
    }
}

function loadTagsFile(raw, tagsFile, dimensions, extraDimensions) {
    const doc = readYaml(raw, tagsFile);
    if (doc === null || doc === undefined) return;
    if (!isPlainObject(doc)) {
        throw new Error(`${tagsFile} must contain a YAML mapping.`);
    }
    rejectCopiedFeature(doc, tagsFile);
    if (doc.topics !== undefined) {
        dimensions.topic = {
            name: 'topic',
            source: 'tags-file',
            entries: parseEntries(doc.topics, `${tagsFile}.topics`),
        };
    }
    if (doc.dimensions !== undefined) {
        if (!Array.isArray(doc.dimensions)) {
            throw new Error(`${tagsFile}.dimensions must be an array.`);
        }
        const seenDims = new Set(['topic']);
        for (let i = 0; i < doc.dimensions.length; i++) {
            const dim = doc.dimensions[i];
            const where = `${tagsFile}.dimensions[${i}]`;
            if (!isPlainObject(dim)) {
                throw new Error(`${where} must be an object.`);
            }
            assertDimId(dim.id, where);
            if (seenDims.has(dim.id)) {
                throw new Error(`Duplicate dimension "${dim.id}" in ${tagsFile}.`);
            }
            seenDims.add(dim.id);
            dimensions[dim.id] = {
                name: dim.id,
                source: 'tags-file',
                entries: parseEntries(dim.values ?? [], `${where}.values`),
            };
            extraDimensions.push(dim.id);
        }
    }
}

export const DEFAULT_MAP_DIR = '.archlens/project-map';

// A named path is relative to the repository; an absolute one must lie inside it.
function repoPath(repo, named, fallback, option) {
    if (named === undefined) return fallback;
    if (typeof named !== 'string' || !named.trim()) throw new TypeError(`${option} must be a non-empty path.`);
    const path = relative(resolve(repo), resolve(repo, named));
    if (isAbsolute(path) || path === '..' || path.startsWith(`..${sep}`))
        throw new Error(`${option} "${named}" must be inside the repository.`);
    return path.split(sep).join('/');
}

const stateName = (head) =>
    head === ':staged' ? 'the staged state' : head === ':working' ? 'the working state' : `revision ${head}`;

// @topic code-tag-registry
/** Globs for the map files directly in a repository folder. */
export function mapGlobs(mapDir) {
    const prefix = mapDir ? `${mapDir}/` : '';
    return [`${prefix}*.yaml`, `${prefix}*.yml`];
}

// @topic code-tag-registry
/** The map entries of one state, from its `texts` reply. A file listed but not readable is an error. */
export function parseMapTexts(texts, mapDir, warnings = []) {
    const prefix = mapDir ? `${mapDir}/` : '';
    const files = Object.keys(texts)
        .filter((path) => path.startsWith(prefix) && !path.slice(prefix.length).includes('/'))
        .filter((path) => path.endsWith('.yaml') || path.endsWith('.yml'))
        .sort();
    const entries = [];
    const seen = new Set();
    for (const path of files) {
        if (texts[path] === null) throw new Error(`Map file "${path}" could not be read.`);
        const item = readYaml(texts[path], path);
        if (!isPlainObject(item)) {
            warnings.push(`Skipped non-object map file ${path}.`);
            continue;
        }
        if (typeof item.id !== 'string' || !item.id.trim()) {
            warnings.push(`Skipped map file ${path} without a string id.`);
            continue;
        }
        const id = item.id.trim();
        if (seen.has(id)) {
            warnings.push(`Duplicate map node id "${id}" in ${path}.`);
            continue;
        }
        seen.add(id);
        const entry = { id, description: typeof item.description === 'string' ? item.description.trim() : '' };
        for (const key of ['title', 'type', 'status', 'parent']) {
            if (typeof item[key] === 'string') entry[key] = key === 'title' ? item[key].trim() : item[key];
        }
        entries.push(entry);
    }
    return { entries, files };
}

// @topic code-tag-registry
/** The tag list and project map as `head` has them; `snapshot` names the commit or tree they were read from. */
export async function loadTagRegistry({ repo, head, tagsFile: namedTags, mapDir: namedMap, binary, build }) {
    if (typeof repo !== 'string' || !repo.trim()) {
        throw new TypeError('loadTagRegistry requires a non-empty repo path.');
    }
    if (typeof head !== 'string' || !head) {
        throw new TypeError('loadTagRegistry requires a head: a revision, :staged or :working.');
    }
    const tagsFile = repoPath(repo, namedTags, '.archlens/tags.yaml', 'tagsFile');
    const mapDir = repoPath(repo, namedMap, DEFAULT_MAP_DIR, 'mapDir');
    const reply = await run(
        { repo, head, texts: [tagsFile, ...mapGlobs(mapDir)] },
        [{ id: 'registry', query: query().repositoryFiles(tagsFile) }],
        { ...(binary !== undefined ? { binary } : {}), ...(build !== undefined ? { build } : {}) },
    );
    const { texts } = reply;
    const dimensions = {
        feature: { name: 'feature', source: 'map', entries: [] },
        topic: { name: 'topic', source: 'tags-file', entries: [] },
    };
    const extraDimensions = [];
    const warnings = [];
    if (texts[tagsFile] === null) throw new Error(`tagsFile "${tagsFile}" could not be read in ${stateName(head)}.`);
    const hasTagsFile = texts[tagsFile] !== undefined;
    if (hasTagsFile) loadTagsFile(texts[tagsFile], tagsFile, dimensions, extraDimensions);
    else if (namedTags !== undefined) throw new Error(`tagsFile "${namedTags}" does not exist in ${stateName(head)}.`);
    const { entries, files } = parseMapTexts(texts, mapDir, warnings);
    if (!files.length && namedMap !== undefined)
        throw new Error(`mapDir "${namedMap}" does not exist in ${stateName(head)}.`);
    dimensions.feature = { name: 'feature', source: 'map', entries };
    const configured = hasTagsFile || files.length > 0;
    return { tagsFile, mapDir, configured, dimensions, extraDimensions, warnings, snapshot: reply.snapshot };
}

// @topic code-tag-registry
export function toCodeTagRow(item) {
    const attrs = item.attrs ?? {};
    const row = {
        id: item.id,
        dimension: String(attrs.dimension ?? ''),
        value: String(attrs.value ?? ''),
        targetKind: attrs.targetKind ?? 'unattached',
        language: attrs.language ?? 'typescript',
        tagLine: Number.isSafeInteger(attrs.tagLine) ? attrs.tagLine : (item.location?.line ?? 0),
        file: item.location?.file ?? '',
        location: item.location,
    };
    if (typeof attrs.symbol === 'string') row.symbol = attrs.symbol;
    if (typeof attrs.exported === 'boolean') row.exported = attrs.exported;
    if (typeof attrs.joinKey === 'string') row.joinKey = attrs.joinKey;
    return row;
}

// @topic code-tag-registry
export function assertSameSnapshot(registry, reply) {
    if (reply.snapshot !== registry.snapshot)
        throw new Error(
            `The tag list was read from ${registry.snapshot}, the code from ${reply.snapshot}. Run the check again.`,
        );
}

// @topic code-tag-registry
/** The tags of one reply, by value and by place. */
export function tagView(registry, snapshot, answer) {
    const rows = answer.items.map(toCodeTagRow);
    const usage = new Map();
    for (const row of rows) {
        const key = `${row.dimension}\0${row.value}`;
        let bucket = usage.get(key);
        if (!bucket) {
            bucket = { count: 0, files: new Set() };
            usage.set(key, bucket);
        }
        bucket.count++;
        if (row.file) bucket.files.add(row.file);
    }
    return {
        snapshot,
        limits: answer.limits,
        unmeasured: answer.unmeasured,
        rows,
        list(dimension) {
            const dims = dimension
                ? registry.dimensions[dimension]
                    ? [dimension]
                    : []
                : Object.keys(registry.dimensions);
            const result = [];
            for (const dim of dims) {
                for (const entry of registry.dimensions[dim].entries) {
                    const bucket = usage.get(`${dim}\0${entry.id}`);
                    result.push({
                        dimension: dim,
                        id: entry.id,
                        description: entry.description || entry.title || '',
                        count: bucket ? bucket.count : 0,
                        files: bucket ? [...bucket.files].sort() : [],
                    });
                }
            }
            return result;
        },
        places(dimension, value) {
            return rows.filter((row) => row.dimension === dimension && row.value === value);
        },
        forPlace(file, symbol) {
            return rows.filter((row) => row.file === file && (symbol === undefined || row.symbol === symbol));
        },
        suggest(dimension, word, opts) {
            return suggestNearestTags(registry, dimension, word, opts);
        },
    };
}

// @topic query-engine-evaluation
export async function queryTags(capture, registry, options = {}) {
    const effectiveCapture = registry.extraDimensions.length
        ? { ...capture, tagDimensions: registry.extraDimensions }
        : { ...capture };
    const reply = await run(
        effectiveCapture,
        [{ id: 'tags', query: query().extensions({ kind: 'code-tag' }) }],
        options,
    );
    assertSameSnapshot(registry, reply);
    return tagView(registry, reply.snapshot, reply.results[0]);
}
