// @feature code-tags-and-map-linking

const EXCLUDED_DIRS =
    /(^|\/)(__tests__|__mocks__|fixtures|snapshots|__snapshots__|generated|dist|node_modules|tests|test)\//;
const EXCLUDED_FILES =
    /(\.(test|spec)\.[cm]?[jt]sx?|\.d\.[cm]?ts|_tests?\.rs|(?:^|\/)(?:test_[^/]*|[^/]*_test|conftest)\.py)$/;
const EXCLUDED_TEST_HELPERS = /(?:^|\/).*[-_.]test[-_.]helpers?\./i;
const MEMBER_FN_SUBKINDS = new Set(['method', 'function', 'constructor', 'getter', 'setter']);
// Calls whose result is a component.
const COMPONENT_WRAPPER_RE = /^(React\.)?(memo|forwardRef)$/;

// @topic source-classification
export const defaultExcludePaths = (file) => {
    const normalized = String(file ?? '').replace(/\\/g, '/');
    return EXCLUDED_DIRS.test(normalized) || EXCLUDED_FILES.test(normalized) || EXCLUDED_TEST_HELPERS.test(normalized);
};
// @topic source-classification
export const languageForFile = (file) =>
    file.endsWith('.py')
        ? 'python'
        : file.endsWith('.rs')
          ? 'rust'
          : file.endsWith('.wgsl')
            ? 'wgsl'
            : /\.[cm]?[jt]sx?$/.test(file)
              ? 'typescript'
              : 'unknown';
// @topic code-tag-registry
export const isNonEmptySubset = (sub, sup) => sub.size > 0 && [...sub].every((item) => sup.has(item));
// @topic code-tag-registry
export const isBaseSkipped = (file, baseGaps) => baseGaps.allIncomplete || baseGaps.files.has(file);

function pushMapList(map, key, row) {
    const list = map.get(key);
    if (list) list.push(row);
    else map.set(key, [row]);
}

// @topic code-tag-registry
export function buildTagIndex(tags, unparsedShaders = new Set()) {
    const byJoinKey = new Map();
    const byFile = new Map();
    const taggedFeatures = new Set();
    for (const tag of tags) {
        const unattached = tag.targetKind === 'unattached';
        // In an unparsed shader there is no declaration to attach to; the feature is still tagged there.
        if (unattached && !unparsedShaders.has(tag.file)) continue;
        if (tag.dimension === 'feature' && tag.value) taggedFeatures.add(tag.value);
        if (unattached) continue;
        if (tag.targetKind === 'file') {
            if (tag.file) pushMapList(byFile, tag.file, tag);
        } else if (tag.joinKey) {
            pushMapList(byJoinKey, tag.joinKey, tag);
        }
    }
    return { byJoinKey, byFile, taggedFeatures };
}

// @topic code-tag-registry
export function valuesForDim(list, dimension) {
    const values = new Set();
    for (const tag of list) if (tag.dimension === dimension && tag.value) values.add(tag.value);
    return values;
}

// The engine states what a variable holds. Only where it cannot does a wrapper's name tell.
const isCallableVar = (decl) =>
    decl.attrs?.valueKind === 'function' ||
    decl.attrs?.initializer === 'function' ||
    (decl.attrs?.valueKind === undefined &&
        decl.attrs?.initializer === 'call' &&
        COMPONENT_WRAPPER_RE.test(decl.attrs.initializerCallee ?? ''));

const isVariable = (decl) => ['variable', 'const', 'constant'].includes(String(decl.subkind ?? '').toLowerCase());
// Subkinds that declare no function; a Rust module's own items are declarations themselves.
const NEVER_FUNCTIONS = new Set(['type', 'interface', 'enum']);

// @topic code-tag-registry
/**
 * Every exported declaration is a `function` (it owes a topic), `other` (provably not a function)
 * or `undecided`. A kind this list does not know is `undecided`.
 */
export function exportKind(decl) {
    const language = languageForFile(decl.location?.file ?? '');
    const subkind = String(decl.subkind ?? '').toLowerCase();
    if (['function', 'component', 'class'].includes(subkind)) return 'function';
    if (NEVER_FUNCTIONS.has(subkind) || (subkind === 'namespace' && language === 'rust')) return 'other';
    if (!isVariable(decl)) return 'undecided';
    if (isCallableVar(decl)) return 'function';
    return decl.attrs?.valueKind === 'value' ? 'other' : 'undecided';
}

const identityOf = (entity, file) =>
    [
        file,
        entity.qualifiedName || entity.name || '',
        entity.kind ?? '',
        String(entity.subkind ?? '').toLowerCase(),
        String(Boolean(entity.exported)),
        exportKind(entity),
    ].join('\0');

// @topic code-tag-registry
export const entityKey = (entity) => identityOf(entity, entity.location?.file ?? '');

// @topic code-tag-registry
/** Whether the base had it: at the same place, or in the file this one was renamed from. */
export function wasAtBase(entity, baseKeys, renames) {
    const renamedFrom = renames[entity.location?.file ?? ''];
    return (
        baseKeys.has(entityKey(entity)) || (renamedFrom !== undefined && baseKeys.has(identityOf(entity, renamedFrom)))
    );
}

// @topic code-tag-registry
/**
 * One row for each name a declaration exports as a value. The engine lists them for TS and JS;
 * without a list the declaration's own name is the exported one.
 */
export function exportedNames(decl) {
    if (decl.exported !== true) return [];
    const own = decl.qualifiedName || decl.name || '';
    const names = decl.attrs?.exportedAs;
    if (!names) return [{ ...decl, publicName: own, symbol: own }];
    return names.map((row) => ({
        ...decl,
        publicName: row.name,
        symbol: row.name === 'default' ? (row.local ?? own) : row.name,
        // A destructured name has its own type, and no call of its own to guess from.
        attrs:
            'valueKind' in row
                ? {
                      ...decl.attrs,
                      valueKind: row.valueKind ?? undefined,
                      initializerCallee: undefined,
                  }
                : decl.attrs,
    }));
}

const nameKey = (name, file) => [file, name.publicName, exportKind(name)].join('\0');

// @topic code-tag-registry
export const exportedNameKeys = (decls) =>
    new Set(decls.flatMap(exportedNames).map((name) => nameKey(name, name.location?.file ?? '')));

// @topic code-tag-registry
/** Whether the base exported this name, from the same file or the one it was renamed from. */
export function wasExportedAtBase(name, baseNames, renames) {
    const file = name.location?.file ?? '';
    const renamedFrom = renames[file];
    return (
        baseNames.has(nameKey(name, file)) || (renamedFrom !== undefined && baseNames.has(nameKey(name, renamedFrom)))
    );
}

// @topic code-tag-registry
export function isCallableOrComponent(decl, includeClass) {
    const file = decl.location?.file ?? '';
    const lang = languageForFile(file);
    if (lang === 'unknown') return false;
    const subkind = String(decl.subkind ?? '').toLowerCase();
    if (decl.kind === 'member') return !includeClass && MEMBER_FN_SUBKINDS.has(subkind);
    if (subkind === 'function' || subkind === 'component') return true;
    if (subkind === 'class') return includeClass;
    if (subkind === 'method') return !includeClass;
    if (isVariable(decl)) return isCallableVar(decl);
    return false;
}
