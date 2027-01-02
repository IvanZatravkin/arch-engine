#!/usr/bin/env node
'use strict';

// Writes the notices of the built program to stdout, or with --check fails when THIRD_PARTY_NOTICES.md is out of date.

const fs = require('node:fs');
const path = require('node:path');

const { rustInventory } = require('./notices/crates.cjs');
const { fdlibmRow, portedNoticeRows, ts7LibsRow } = require('./notices/engine-assets.cjs');
const { compareRows, renderNotices } = require('./notices/rust-text.cjs');
const { loadStdExtraNotices, rustStdRow } = require('./notices/standard.cjs');

const SCOPE = [
    'What the program `bin/arch-engine` for x86_64-unknown-linux-gnu contains: the runtime crates of Cargo.lock with their license files, the Rust standard library, the TypeScript library definitions, Sun fdlibm and the ports of minimatch, brace-expansion, balanced-match and yaml.',
    'Where a license offers a choice, MIT or Apache-2.0 is selected when available. Texts that a crate leaves out of its archive come from third-party-licenses/manifest.json.',
    'The Rust grammar in scripts/rust-grammar/ has its license beside it.',
].join(' ');

function generate(root = path.resolve(__dirname, '..')) {
    const rows = [
        ...rustInventory(root, [], { rustRootPackage: 'arch-engine-host' }),
        rustStdRow(),
        ...loadStdExtraNotices(root, []),
        fdlibmRow(root),
        ts7LibsRow(root),
        ...portedNoticeRows(root),
    ];
    return renderNotices(SCOPE, rows.sort(compareRows));
}

module.exports = { generate };

if (require.main === module) {
    try {
        if (!process.argv.includes('--check')) process.stdout.write(generate());
        else if (fs.readFileSync(path.resolve(__dirname, '../THIRD_PARTY_NOTICES.md'), 'utf8') !== generate()) {
            throw new Error('THIRD_PARTY_NOTICES.md is stale');
        }
    } catch (error) {
        process.stderr.write(`${error.message}\n`);
        process.exitCode = 1;
    }
}
