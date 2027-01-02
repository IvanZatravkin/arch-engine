'use strict';

const { checkTsrsDependencies, checkNagaVersion } = require('./cargo-policy.cjs');
const { validateTs7Data } = require('./source-shape.cjs');
const { registries } = require('./registries.cjs');
const inventory = require('./inventory.json');
const { repoPath } = require('./inventory.cjs');

const edges = {
    normal: {
        types: [],
        engine: ['types'],
        tsrs: ['types', 'engine'],
        'lang-ts': ['types', 'engine', 'tsrs'],
        'lang-rust': ['types', 'engine'],
        'lang-wgsl': ['types'],
        'lang-syntax': ['types', 'engine'],
        yaml: [],
        'lang-yaml': ['types', 'engine', 'yaml'],
        query: ['types', 'engine'],
        near: ['types'],
        facts: ['types', 'engine', 'yaml'],
        capture: ['types', 'engine', 'facts', 'inputs'],
        collect: ['types', 'engine', 'facts', 'tsrs', 'lang-ts', 'lang-rust', 'lang-wgsl', 'lang-syntax', 'lang-yaml'],
        host: ['types', 'engine', 'facts', 'capture', 'collect', 'query', 'near', 'evidence', 'inputs', 'tsrs'],
        runtime: ['facts'],
        inputs: ['facts', 'runtime'],
        evidence: ['types', 'engine', 'facts', 'runtime', 'query', 'tsrs', 'lang-rust'],
        'build-id': [],
    },
    dev: {
        'lang-wgsl': ['engine'],
        evidence: ['inputs', 'lang-syntax'],
        query: ['lang-rust'],
        host: ['build-id'],
    },
    build: {
        host: ['build-id'],
    },
};
const families = [
    { file: 'tsrs/src/session.rs' },
    { file: 'tsrs/src/resolver.rs' },
    { file: 'lang-ts/src/ts_evidence.rs' },
    { file: 'lang-ts/src/graph/typescript.rs' },
    { file: 'lang-rust/src/graph/rust/architecture.rs' },
    { file: 'lang-rust/src/graph/rust/uses.rs' },
    { file: 'lang-wgsl/src/wgsl/contracts.rs' },
    { file: 'lang-wgsl/src/graph/wgsl.rs' },
    { file: 'capture/src/git.rs' },
    { file: 'facts/src/yaml.rs' },
    { file: 'facts/src/js.rs' },
    { file: 'inputs/src/formats/test_results/mod.rs', publicChildren: ['api'] },
];
const dispatch = {
    sources: [/^(?:host|collect|engine|types|query|evidence)\//, '', 'Demand::for_queries'],
    steps: [/^(?:engine|lang-|query|host|evidence)\//, 'Action|Step', 'the steps! Operation'],
    formats: [
        /^(?:facts|inputs|capture|host|collect)\//,
        'Format|Loaded|ConnectorId',
        'Format::for_kind or find_connector_for_kind',
    ],
};

const remedies = {
    languages: 'dispatch through language_by_id',
    sources: 'dispatch through Demand::for_queries',
    steps: 'use the registered steps! operation',
    formats: 'use Format::for_kind or find_connector_for_kind',
};

const engineRules = {
    name: 'engine',
    cargo({ meta, packages, report, prefix }) {
        checkTsrsDependencies(meta, packages, report, prefix);
    },
    dispatch(file, code, lists, fail) {
        if (/^host\//.test(file) && /\b(?:pub(?:\s*\([^)]*\))?\s+)?mod\s+cmd_\w+\s*(?:;|\{)/.test(code))
            fail(file, 'remove inline cmd_* modules; keep command implementations in host/src/commands');
        if (file === 'facts/src/review_bundle.rs' && /\bwith_formats!\s*\(\s*measured\s+new_review\s*\)/.test(code))
            fail(file, 'remove measured new_review; this file derives only measured_inputs');
    },
    sources({ root, files, read, workspacePackages, fail, prefix }) {
        for (const file of files.keys()) {
            if (/^host\/src\/cmd_[^/]+\.rs$/.test(file))
                fail(file, "remove obsolete forwarding file; put command implementations in the crate's src/commands");
        }
        checkNagaVersion(root, files, read, workspacePackages, fail, prefix);
        validateTs7Data(files, read, fail);
    },
};

/** @topic rust-cargo-analysis */
function engineSettings({ prefix, parserWasm }) {
    return {
        prefix,
        parserWasm,
        crates: Object.keys(edges.normal),
        external: [],
        rules: [engineRules],
        tables: {
            edges,
            families,
            registries,
            dispatch,
            remedies,
            registryOnly: true,
            inventory: {
                ...inventory,
                privateStateOwners: inventory.privateStateOwners.map((owner) => ({
                    ...owner,
                    path: repoPath(owner.path, prefix),
                })),
            },
            hostPackages: new Set(['build-id', 'capture', 'host']),
            generatedBuildPackages: new Set(['host']),
            generatedIncludes: new Map(),
            ioMessage: 'host I/O is owned by build code, capture and host; pass captured data into this crate instead',
            queryCrates: ['host'],
            manifestMessage: 'load manifests only via inputs.rs (host load_checked)',
            listDispatch: {
                languages: { operation: 'language_by_id', types: 'Language|TreeSitterLanguage' },
                steps: { operation: 'the registered steps! operation', types: 'Step|Action|QueryStep' },
            },
            formatCallbacks: {
                'facts/src/model/review.rs': [['format_list::with_formats', 'review_views']],
                'facts/src/review_bundle.rs': [['format_list::with_formats', 'measured_inputs']],
            },
            measuredFiles: /^(?:host\/src\/(?:inputs|query)|facts\/src\/review_bundle)\.rs$/,
        },
    };
}

module.exports = { engineSettings };
