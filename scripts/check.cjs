#!/usr/bin/env node
'use strict';

// Every check of this repository, one after the other. A failure doesn't stop the ones after it.

const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
process.env.ARCH_ENGINE_CACHE_MB = '0';
const env = {
    ...process.env,
    CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS || '3',
    CARGO_INCREMENTAL: '1',
    CARGO_PROFILE_DEV_DEBUG: '0',
};
// The Node tests ask the program built here, not one that the caller's shell names.
delete env.ARCH_ENGINE_BINARY;
const { version: VERSION } = require('../package.json');

function run(command, args) {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'inherit'] });
        const chunks = [];
        child.stdout.on('data', (chunk) => {
            chunks.push(chunk);
            process.stdout.write(chunk);
        });
        child.on('error', reject);
        child.on('close', (code, signal) => {
            if (code === 0) resolve(Buffer.concat(chunks).toString('utf8'));
            else reject(new Error(`${command} ${args.slice(0, 2).join(' ')} ended with ${signal ?? code}`));
        });
    });
}

const cargo = (...args) => run('cargo', args);
const node = (...args) => run(process.execPath, args);
const sum = (text, pattern) => [...text.matchAll(pattern)].reduce((total, row) => total + Number(row[1]), 0);

async function rustTests() {
    const text = await cargo(
        'test',
        '--workspace',
        '--locked',
        '--offline',
        '--no-fail-fast',
        '--',
        '--test-threads=3',
    );
    const passed = sum(text, /^test result: ok\. (\d+) passed/gm);
    const ignored = sum(text, /^test result: .*?(\d+) ignored/gm);
    if (!passed) throw new Error('no Rust test ran');
    return `${passed} Rust tests passed, ${ignored} ignored`;
}

// The client's tests ask the built program. A skipped test means that it was not found.
async function nodeTests() {
    await node('scripts/build.cjs');
    const tests = fs.readdirSync(path.join(ROOT, 'tests')).filter((name) => name.endsWith('.test.cjs'));
    const required = ['query-client.test.cjs', 'engine-boundaries.test.cjs'];
    const missing = required.filter((name) => !tests.includes(name));
    if (missing.length) throw new Error(`tests/ has no ${missing.join(', ')}`);
    const files = tests.sort().map((name) => `tests/${name}`);
    const text = await node('--test', '--test-concurrency=1', '--test-reporter=tap', ...files);
    const count = (name) => sum(text, new RegExp(`^# ${name} (\\d+)$`, 'gm'));
    if (!count('pass') || count('skipped') || count('todo')) {
        throw new Error(`${count('pass')} Node tests passed, ${count('skipped')} skipped, ${count('todo')} todo`);
    }
    return `${count('pass')} Node tests passed`;
}

async function crates() {
    const text = execFileSync('cargo', ['metadata', '--no-deps', '--offline', '--format-version', '1'], {
        cwd: ROOT,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
    });
    const { packages } = JSON.parse(text);
    const other = packages.filter((pkg) => pkg.version !== VERSION).map((pkg) => `${pkg.name} ${pkg.version}`);
    if (other.length) throw new Error(`package.json has version ${VERSION}, but Cargo has ${other.join(', ')}`);
    return `${packages.length} crates, version ${VERSION}`;
}

// Asks the program that the Node tests built: every tag in this repository's own code must be in .archlens/.
async function tags() {
    const { checkTagRules } = await import('../clients/query/index.mjs');
    const report = await checkTagRules({
        repo: ROOT,
        head: ':working',
        binary: path.join(ROOT, 'bin', 'arch-engine'),
        rules: { unknownValues: true, requireTags: false },
    });
    const wrong = report.errors.map((error) => error.message);
    const unread = report.checks.unknownValues.notChecked.map(
        (row) => `${row.cause}${row.file ? `: ${row.file}` : ''}`,
    );
    if (report.status !== 'clean') throw new Error([report.status, ...wrong, ...unread].join('\n  '));
    if (!report.stats.totalTags) throw new Error('no tag was read');
    return `${report.stats.totalTags} tags`;
}

const LINTS = ['-D', 'warnings', '-D', 'clippy::too_many_lines'];

// A program that builds on the crates may leave the search by meaning out.
async function withoutMeaning() {
    const host = ['-p', 'arch-engine-host', '--no-default-features', '--locked', '--offline'];
    await cargo('clippy', ...host, '--all-targets', '--', ...LINTS);
    const text = await cargo('test', ...host, '--test', 'batch', 'built_without_search_by_meaning');
    if (sum(text, /^test result: ok\. (\d+) passed/gm) !== 1) throw new Error('its one test did not run');
}
const CHECKS = [
    ['crates', crates],
    ['format', () => cargo('fmt', '--all', '--', '--check')],
    ['clippy', () => cargo('clippy', '--workspace', '--all-targets', '--locked', '--offline', '--', ...LINTS)],
    ['without meaning', withoutMeaning],
    ['source size', () => node('scripts/check-source-size.cjs')],
    ['boundaries', () => node('scripts/check-rust-boundaries.cjs')],
    ['notices', () => node('scripts/generate-third-party-notices.cjs', '--check')],
    ['Rust tests', rustTests],
    ['Node tests', nodeTests],
    ['tags', tags],
];

// These return a count; the others return what they printed.
const COUNTED = ['crates', 'Rust tests', 'Node tests', 'tags'];

async function main() {
    const summary = [];
    for (const [label, action] of CHECKS) {
        console.log(`\n== ${label}`);
        try {
            const result = await action();
            summary.push(`passed  ${label}${COUNTED.includes(label) ? `: ${result}` : ''}`);
        } catch (error) {
            summary.push(`FAILED  ${label}: ${error.message}`);
            process.exitCode = 1;
        }
    }
    console.log(`\n${summary.join('\n')}`);
}

main();
