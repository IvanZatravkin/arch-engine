#!/usr/bin/env node
'use strict';

// Builds the program and packs the one archive, for Linux x64: out/arch-engine-<version>.tgz

const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { build } = require('./build.cjs');

const ROOT = path.resolve(__dirname, '..');
// The oldest glibc that clients/query/locate.mjs accepts.
const OLDEST_GLIBC = [2, 35];

// The linker notes the glibc versions a program needs. A weak one may be absent.
function checkGlibc(program) {
    const notes = execFileSync('readelf', ['--version-info', '--wide', program], {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
    });
    const needed = [...notes.matchAll(/Name: GLIBC_(\d+)\.(\d+)\S*\s+Flags: none/g)].map((row) => [
        Number(row[1]),
        Number(row[2]),
    ]);
    if (!needed.length) throw new Error(`readelf names no glibc version in ${program}`);
    const newest = needed.sort((a, b) => b[0] - a[0] || b[1] - a[1])[0];
    if (newest[0] > OLDEST_GLIBC[0] || (newest[0] === OLDEST_GLIBC[0] && newest[1] > OLDEST_GLIBC[1])) {
        throw new Error(`The program needs glibc ${newest.join('.')}; the package promises ${OLDEST_GLIBC.join('.')}.`);
    }
    return newest.join('.');
}

// What a packed script loads by a relative path must be packed too.
function missingImports(packed) {
    const scripts = [...packed.keys()].filter((file) => /\.[cm]js$/.test(file));
    return scripts.flatMap((file) => {
        const source = fs.readFileSync(path.join(ROOT, file), 'utf8');
        const named = [...source.matchAll(/\b(?:from|import|require|require\.resolve)\s*\(?\s*'(\.[^'\n]+)'/g)];
        return named
            .map((match) => path.posix.join(path.posix.dirname(file), match[1]))
            .filter((target) => !packed.has(target))
            .map((target) => `${target} (loaded by ${file})`);
    });
}

// Without a model, only a program that has the search by meaning says how to fetch one.
function checkMeaning(program) {
    const query = [['repositoryFiles'], ['limit', 1], ['near', 'a question']];
    const args = ['query', '--repo', ROOT, '--head', 'HEAD', '--query', JSON.stringify(query)];
    const env = { ...process.env, ARCH_ENGINE_CACHE_MB: '0', ARCH_ENGINE_MODEL: path.join(ROOT, 'no-model') };
    const { limits } = JSON.parse(execFileSync(program, args, { encoding: 'utf8', env }));
    if (!limits.some((limit) => limit.detail?.includes('arch-engine model get'))) {
        const said = limits.map((limit) => limit.detail).join(' ');
        throw new Error(`The program was built without search by meaning: ${said}`);
    }
}

function checkContents(files) {
    const packed = new Map(files.map((file) => [file.path, file]));
    const { exports: entries, bin } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const named = Object.values(entries).flatMap((entry) => (typeof entry === 'string' ? entry : Object.values(entry)));
    const extra = ['bin/arch-engine', 'bin/model.mjs', 'clients/query/GUIDE.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md'];
    const needed = [...named, ...Object.values(bin), ...extra].map((file) => path.posix.normalize(file));
    const isPacked = (file) =>
        file.endsWith('/*') ? [...packed.keys()].some((name) => name.startsWith(file.slice(0, -1))) : packed.has(file);
    const absent = [...needed.filter((file) => !isPacked(file)), ...missingImports(packed)];
    if (absent.length) throw new Error(`The archive has no ${absent.join(', ')}`);
    const tests = [...packed.keys()].filter((file) => /\.test\.|test-helpers/.test(file));
    if (tests.length) throw new Error(`The archive has tests: ${tests.join(', ')}`);
    if (!(packed.get('bin/arch-engine').mode & 0o100)) throw new Error('The packed program is not executable.');
}

function pack() {
    const program = build();
    const glibc = checkGlibc(program);
    checkMeaning(program);
    const out = path.join(ROOT, 'out');
    fs.mkdirSync(out, { recursive: true });
    const report = execFileSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', out], {
        cwd: ROOT,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'inherit'],
    });
    const [packed] = JSON.parse(report);
    checkContents(packed.files);
    const archive = path.join(out, packed.filename);
    const sha256 = createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
    console.log(`${packed.files.length} files, ${packed.size} bytes, glibc ${glibc}\n${sha256}  ${archive}`);
}

module.exports = { checkContents, checkMeaning };

if (require.main === module) pack();
