#!/usr/bin/env node
'use strict';

// Builds the release program and puts it where the package expects it: bin/arch-engine.

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PROGRAM = path.join(ROOT, 'bin', 'arch-engine');

// The program must not contain folders of the machine it was built on. Cargo and the C compiler both let the last
// matching prefix win, so the broad ones go first.
function neutralPaths(target) {
    const home = os.homedir();
    const mappings = [
        [home, '/home'],
        [path.resolve(process.env.CARGO_HOME || path.join(home, '.cargo')), '/cargo'],
        [ROOT, '/arch-engine'],
        [target, '/target'],
    ];
    const spaced = mappings.find(([from]) => /\s/.test(from));
    if (spaced) throw new Error(`Build in a folder without spaces in its path: ${spaced[0]}`);
    const flags = (name) => mappings.map(([from, to]) => `${name}=${from}=${to}`);
    return {
        CARGO_ENCODED_RUSTFLAGS: flags('--remap-path-prefix').join('\x1f'),
        CFLAGS: [process.env.CFLAGS, ...flags('-ffile-prefix-map')].filter(Boolean).join(' '),
    };
}

function build() {
    const target = path.resolve(ROOT, process.env.CARGO_TARGET_DIR || 'target');
    const env = {
        ...process.env,
        ...neutralPaths(target),
        CARGO_TARGET_DIR: target,
        CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS || '3',
        CARGO_INCREMENTAL: '0',
        CARGO_PROFILE_RELEASE_DEBUG: '0',
    };
    const args = ['build', '--release', '--locked', '--offline', '-p', 'arch-engine-host', '--bin', 'arch-engine'];
    execFileSync('cargo', args, { cwd: ROOT, stdio: 'inherit', env });
    const next = `${PROGRAM}.${process.pid}.tmp`;
    fs.copyFileSync(path.join(target, 'release', 'arch-engine'), next);
    fs.chmodSync(next, 0o755);
    fs.renameSync(next, PROGRAM);
    return PROGRAM;
}

module.exports = { build };

if (require.main === module) console.log(build());
