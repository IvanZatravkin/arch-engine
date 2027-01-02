import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { defaultBinary } from './locate.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const LINUX = { env: {}, platform: 'linux', arch: 'x64', glibc: '2.35' };

function folder(t) {
    const dir = mkdtempSync(join(tmpdir(), 'arch-engine-locate-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
}

function program(file, body) {
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
    return file;
}

test('the program is an absolute regular file, for a system it was built for', (t) => {
    const dir = folder(t);
    const packaged = program(join(dir, 'program'), 'exit 0');
    assert.equal(defaultBinary({ ...LINUX, packaged }), packaged);
    assert.equal(defaultBinary({ ...LINUX, packaged, glibc: '3.0' }), packaged);
    // A named program is the caller's own choice, on any system.
    assert.equal(defaultBinary({ env: { ARCH_ENGINE_BINARY: packaged }, platform: 'darwin' }), packaged);

    const refused = [
        [{ env: { ARCH_ENGINE_BINARY: 'bin/program' } }, /ARCH_ENGINE_BINARY must be an absolute path/],
        [{ env: { ARCH_ENGINE_BINARY: dir } }, /ARCH_ENGINE_BINARY is not a regular file/],
        [{ env: { ARCH_ENGINE_BINARY: join(dir, 'absent') } }, /program not found at ARCH_ENGINE_BINARY/],
        [{ platform: 'darwin', arch: 'arm64' }, /no build for darwin-arm64 yet. Available: linux-x64 with glibc 2\.35/],
        [{ arch: 'arm64' }, /no build for linux-arm64-gnu/],
        [{ glibc: null }, /no build for linux-x64-musl/],
        [{ glibc: '2.34' }, /requires glibc 2\.35 or newer \(this system has 2\.34\)/],
        [{ packaged: dir }, /packaged program is not a regular file/],
        [{ packaged: join(dir, 'absent') }, /^Error: arch-engine: program not found at .*absent/],
    ];
    for (const [options, message] of refused) {
        assert.throws(() => defaultBinary({ ...LINUX, packaged, ...options }), message);
    }
});

test('the command passes arguments and status on, and never takes a program from NODE_PATH', (t) => {
    const dir = folder(t);
    for (const file of ['bin/arch-engine.mjs', 'clients/query/locate.mjs']) cpSync(join(ROOT, file), join(dir, file));
    const ran = join(dir, 'decoy-ran');
    const decoys = join(dir, 'elsewhere');
    program(join(decoys, 'arch-engine/bin/arch-engine'), `touch '${ran}'`);
    const command = join(dir, 'bin/arch-engine.mjs');
    const env = { ...process.env, NODE_PATH: decoys, ARCH_ENGINE_BINARY: '' };

    const missing = spawnSync(process.execPath, [command, 'query'], { env, encoding: 'utf8' });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /^arch-engine: program not found at /);
    assert.throws(() => execFileSync('ls', [ran], { stdio: 'ignore' }));

    program(join(dir, 'bin/arch-engine'), 'echo "$@"; exit 3');
    const done = spawnSync(process.execPath, [command, 'query', '--help'], { env, encoding: 'utf8' });
    assert.deepEqual([done.status, done.stdout], [3, 'query --help\n']);
});

test('deleting node_modules and installing again brings a missing program back, as the message says', (t) => {
    const dir = folder(t);
    const source = join(dir, 'source');
    for (const file of ['bin/arch-engine.mjs', 'clients/query/locate.mjs'])
        cpSync(join(ROOT, file), join(source, file));
    program(join(source, 'bin/arch-engine'), 'echo ran');
    const manifest = { name: 'arch-engine', version: '0.0.1', bin: { 'arch-engine': 'bin/arch-engine.mjs' } };
    writeFileSync(join(source, 'package.json'), JSON.stringify(manifest));
    execFileSync('npm', ['pack', '--silent', '--pack-destination', dir], { cwd: source });
    const project = join(dir, 'project');
    mkdirSync(project);
    writeFileSync(join(project, 'package.json'), '{ "name": "project", "private": true }');
    writeFileSync(join(project, 'pnpm-workspace.yaml'), 'packages: []\n');

    const store = join(dir, 'store');
    const pnpm = (...args) => execFileSync('pnpm', [...args, '--store-dir', store], { cwd: project, stdio: 'pipe' });
    const archive = join(dir, 'arch-engine-0.0.1.tgz');
    const installed = join(project, 'node_modules/arch-engine');
    const ask = () =>
        spawnSync(process.execPath, [join(installed, 'bin/arch-engine.mjs'), 'query'], {
            env: { ...process.env, ARCH_ENGINE_BINARY: '' },
            encoding: 'utf8',
        });
    pnpm('add', '--offline', archive);
    assert.equal(ask().stdout, 'ran\n');
    rmSync(join(installed, 'bin/arch-engine'));
    assert.match(
        ask().stderr,
        /program not found at .* delete node_modules and install again; adding the archive again is not enough/,
    );

    pnpm('add', '--offline', archive);
    assert.equal(existsSync(join(installed, 'bin/arch-engine')), false);
    rmSync(join(project, 'node_modules'), { recursive: true });
    pnpm('install', '--offline');
    assert.equal(ask().stdout, 'ran\n');
});
