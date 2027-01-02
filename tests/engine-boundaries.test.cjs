'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { engineSettings } = require('../scripts/rust-boundaries/engine.cjs');
const { checkWorkspaceEdges } = require('../scripts/rust-boundaries/dependencies.cjs');
const { checkDispatch } = require('../scripts/rust-boundaries/registry-dispatch.cjs');
const { validateInventory } = require('../scripts/rust-boundaries/inventory.cjs');
const { withRustSources } = require('../scripts/rust-boundaries/syntax.cjs');

const settings = engineSettings({
    prefix: 'arch-engine-',
    parserWasm: require.resolve('../scripts/rust-grammar/tree-sitter-rust.wasm'),
});
async function sourceErrors(entries, check) {
    const files = new Map(Object.entries(entries));
    const errors = [];
    await withRustSources(
        files,
        (read) => check(files, read, (file, message) => errors.push(file + ': ' + message)),
        settings.parserWasm,
    );
    return errors.join('\n');
}
const fixture = { assert, settings, sourceErrors, validateInventory, emptyInventory: { privateStateOwners: [] } };
require('./support/boundary-engine-shared-tsrs.cjs')(test, fixture);
require('./support/boundary-engine-shared-ts7.cjs')(test, fixture);
require('./support/boundary-engine-shared-suppressions.cjs')(test, fixture);

test('a missing engine crate fails its workspace policy', () => {
    const packages = settings.crates.map((slug) => ({ name: settings.prefix + slug }));
    const issues = [];
    checkWorkspaceEdges(
        packages.filter((pkg) => pkg.name !== settings.prefix + 'query'),
        (issue) => issues.push(issue),
        settings,
    );
    assert.deepEqual(issues, [
        'Cargo.toml: add workspace package ' + settings.prefix + 'query with its declared dependency policy',
    ]);
});

const emptyLists = Object.fromEntries(['languages', 'steps', 'formats'].map((name) => [name, { entries: [] }]));

test('the host crate takes no cmd_* module, inline or as a file', () => {
    const errors = [];
    const fail = (file, message) => errors.push(file + ': ' + message);
    checkDispatch('host/src/lib.rs', 'mod cmd_serve {}', emptyLists, fail, settings);
    const files = new Map([['host/src/cmd_serve.rs', '']]);
    for (const rule of settings.rules)
        rule.sources?.({ files, read: () => ({ code: '' }), fail, prefix: settings.prefix });
    assert.deepEqual(
        errors.filter((error) => error.startsWith('host/')),
        [
            'host/src/lib.rs: remove inline cmd_* modules; keep command implementations in host/src/commands',
            "host/src/cmd_serve.rs: remove obsolete forwarding file; put command implementations in the crate's src/commands",
        ],
    );
});

test('the facts review bundle derives no measured new_review', () => {
    const errors = [];
    checkDispatch(
        'facts/src/review_bundle.rs',
        'crate::format_list::with_formats!(measured measured_inputs); crate::format_list::with_formats!(measured new_review);',
        emptyLists,
        (file, message) => errors.push(file + ': ' + message),
        settings,
    );
    assert.deepEqual(errors, [
        'facts/src/review_bundle.rs: remove measured new_review; this file derives only measured_inputs',
    ]);
});
