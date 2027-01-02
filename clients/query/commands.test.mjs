import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { query } from './builder.mjs';
import { SAMPLE_TAGS_YAML, initGitRepo, makeTempDir, writeProject } from './tags-test-helpers.mjs';

const launcher = fileURLToPath(new URL('../../bin/arch-engine.mjs', import.meta.url));
const client = new URL('../../bin/model.mjs', import.meta.url).href;

// Asynchronous, because the server these tests ask runs in this process.
function node(args, env) {
    return new Promise((resolve) => {
        execFile(process.execPath, args, { env: { ...process.env, ...env } }, (error, stdout, stderr) =>
            resolve({ status: error ? error.code : 0, stdout, stderr }),
        );
    });
}
const launch = (args, env) => node([launcher, ...args], env);
const get = (sources, env) =>
    node(
        [
            '--input-type=module',
            '-e',
            `import { main } from ${JSON.stringify(client)};
             process.exitCode = await main(['get'], ${JSON.stringify(sources)});`,
        ],
        env,
    );

// A tar archive written by hand, so that it can hold a path that tar itself would not write.
function archive(entries) {
    const blocks = entries.flatMap(([name, text]) => {
        const header = Buffer.alloc(512);
        header.write(name, 0);
        header.write('0000644\0', 100);
        header.write('0000000\0', 108);
        header.write('0000000\0', 116);
        header.write(`${text.length.toString(8).padStart(11, '0')}\0`, 124);
        header.write('00000000000\0', 136);
        header.write('        ', 148);
        header.write('0', 156);
        header.write('ustar\u000000', 257);
        const sum = header.reduce((total, byte) => total + byte, 0);
        header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
        const body = Buffer.alloc(Math.ceil(text.length / 512) * 512);
        body.write(text);
        return [header, body];
    });
    return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

const runtime = [
    ['runtime/lib/libonnxruntime.so.1.23.2', 'library'],
    ['runtime/LICENSE', 'licence'],
    ['runtime/include/api.h', 'header'],
];

async function serve(t, bodies) {
    const requests = [];
    const server = createServer((request, response) => {
        requests.push(request.url);
        const body = bodies[request.url];
        if (body) response.end(body);
        else response.writeHead(200).write('half');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => {
        server.closeAllConnections();
        server.close();
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    const source = (path) => ({
        url: `${base}${path}`,
        size: bodies[path]?.length ?? 8,
        sha256: createHash('sha256').update(bodies[path] ?? '').digest('hex'),
    });
    return { requests, source };
}

async function invented(t, entries = runtime) {
    const server = await serve(t, { '/model': Buffer.from('invented model'), '/runtime': archive(entries) });
    const sources = {
        files: [{ name: 'model_quantized.onnx', ...server.source('/model') }],
        archive: server.source('/runtime'),
    };
    return { ...server, sources, folder: await makeTempDir(t, 'arch-engine-model-') };
}

const files = async (folder) => (await readdir(folder, { recursive: true })).sort();

test('model get keeps the library and its licence, and fetches nothing the second time', async (t) => {
    const { sources, folder, requests } = await invented(t);
    const env = { ARCH_ENGINE_MODEL: folder };
    await writeFile(join(folder, 'notes.txt'), 'mine');
    const first = await get(sources, env);
    assert.equal(first.status, 0, first.stderr);
    assert.ok(first.stdout.includes(sources.archive.url));
    assert.deepEqual(await files(folder), [
        'lib',
        'lib/LICENSE',
        'lib/libonnxruntime.so.1.23.2',
        'lib/libonnxruntime.so.1.23.2.sha256',
        'model_quantized.onnx',
        'notes.txt',
    ]);
    assert.equal(
        await readFile(join(folder, 'lib/libonnxruntime.so.1.23.2.sha256'), 'utf8'),
        `${createHash('sha256').update('library').digest('hex')}\n`,
    );
    const second = await get(sources, env);
    assert.equal(second.status, 0, second.stderr);
    assert.deepEqual(requests, ['/model', '/runtime']);
});

test('model get gives no final name to a file with a wrong checksum', async (t) => {
    const { sources, folder } = await invented(t);
    sources.files[0].sha256 = '0'.repeat(64);
    const result = await get(sources, { ARCH_ENGINE_MODEL: folder });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /SHA-256/);
    assert.deepEqual(await files(folder), ['lib']);
});

test('model get refuses an archive with a path that leaves the folder', async (t) => {
    const { sources, folder } = await invented(t, [...runtime, ['runtime/../../escaped', 'outside']]);
    const result = await get(sources, { ARCH_ENGINE_MODEL: folder });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /leaves its folder/);
    assert.deepEqual(await files(folder), ['lib', 'model_quantized.onnx']);
});

test('model get stopped halfway leaves no half file', { timeout: 30_000 }, async (t) => {
    const server = await serve(t, {});
    const folder = await makeTempDir(t, 'arch-engine-model-');
    const sources = { files: [{ name: 'model_quantized.onnx', ...server.source('/stalls') }] };
    const code = `import { main } from ${JSON.stringify(client)};
                  await main(['get'], ${JSON.stringify(sources)});`;
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], {
        env: { ...process.env, ARCH_ENGINE_MODEL: folder },
        stdio: 'ignore',
    });
    const ended = new Promise((resolve) => child.on('close', (status, signal) => resolve(signal)));
    while (!(await files(folder)).some((name) => name.includes('.part-'))) {
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
    child.kill('SIGTERM');
    assert.equal(await ended, 'SIGTERM');
    assert.deepEqual(await files(folder), ['lib']);
});

const dead = 'http://127.0.0.1:1';
const offline = { NODE_USE_ENV_PROXY: '1', HTTP_PROXY: dead, HTTPS_PROXY: dead, ALL_PROXY: dead };

async function repository(t, sourceFiles) {
    const repo = await makeTempDir(t);
    await writeProject(repo, {
        tagsYaml: SAMPLE_TAGS_YAML,
        sourceFiles: { 'tsconfig.json': '{"include":["src/**/*.ts"]}\n', ...sourceFiles },
    });
    const git = initGitRepo(repo);
    git('add', '.');
    git('commit', '-m', 'fixture');
    return { repo, git };
}
const tagged = (topic) => ({
    'src/a.ts': `// @topic ${topic}\nexport function clamp() {\n    return 1;\n}\n`,
});

test('model get ignores a relative cache folder, as the program does', async (t) => {
    const { sources, folder } = await invented(t);
    const result = await get(sources, { ARCH_ENGINE_MODEL: '', XDG_CACHE_HOME: 'kept', HOME: folder });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.startsWith(`Model folder: ${join(folder, '.cache/arch-engine/models')}/`), result.stdout);
});

test('a query gives the same answer without a network, also without a model', async (t) => {
    const { repo } = await repository(t, tagged('clamping'));
    const ask = async (steps, env) => {
        const args = ['query', '--repo', repo, '--head', 'HEAD', '--query', JSON.stringify(steps)];
        const noModel = { ARCH_ENGINE_CACHE_MB: '0', ARCH_ENGINE_MODEL: join(repo, 'no-model') };
        const result = await launch(args, { ...noModel, ...env });
        assert.equal(result.status, 0, result.stderr);
        return JSON.parse(result.stdout);
    };
    const declarations = [['files', 'src/a.ts'], ['declarations']];
    const near = (by) => [...declarations, ['near', { text: 'clamp a number', by }]];
    for (const steps of [declarations, near('words'), near('meaning')]) {
        const answer = await ask(steps, {});
        assert.deepEqual(answer.items.map((item) => item.name), ['clamp']);
        assert.deepEqual(await ask(steps, offline), answer);
        const fetches = answer.limits.filter((limit) => limit.detail.includes('arch-engine model get'));
        assert.equal(fetches.length, steps.at(-1)[1]?.by === 'meaning' ? 1 : 0);
    }
});

test('a wrong model command ends with 2', async () => {
    for (const args of [['model'], ['model', 'got'], ['model', 'get', '--repo']]) {
        assert.equal((await launch(args, offline)).status, 2);
    }
});

const checkTags = async (repo, base, head) =>
    (await launch(['check-tags', '--repo', repo, '--base', base, '--head', head], offline)).status;

test('check-tags ends with 0, 1 or 2 through the launcher, also without a network', async (t) => {
    const { repo: clean } = await repository(t, tagged('clamping'));
    const { repo: wrong } = await repository(t, tagged('invented'));
    assert.equal(await checkTags(clean, 'HEAD', 'HEAD'), 0);
    assert.equal(await checkTags(wrong, 'HEAD', 'HEAD'), 1);
    assert.equal(await checkTags(clean, 'HEAD', 'no-such-revision'), 2);
});

test('check-tags asks for a topic on a new Python lambda, and for none on a new constant', async (t) => {
    const python = '# @topic clamping\ndef clamp(value):\n    return value\n\n\n';
    const { repo, git } = await repository(t, { ...tagged('clamping'), 'src/score.py': python });
    const base = git('rev-parse', 'HEAD');
    for (const [line, status] of [
        ['LIMIT = 3', 0],
        ['LIMITS = (-1, "two")', 0],
        ['go = lambda value: value', 1],
        ['go = clamp', 2],
    ]) {
        await writeFile(join(repo, 'src/score.py'), `${python}${line}\n`);
        git('commit', '-am', 'addition');
        assert.equal(await checkTags(repo, base, 'HEAD'), status, line);
    }
});

test('near is appended as the recipe step the program reads', () => {
    assert.deepEqual(query().files().near({ text: 'crop a box', by: 'words' }).toJSON().steps, [
        ['files'],
        ['near', { text: 'crop a box', by: 'words' }],
    ]);
});

test('the launcher explains its commands, version, removed 0.2.x names and unknown commands', async () => {
    const manifest = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
    const bare = await launch([], offline);
    assert.equal(bare.status, 1);
    for (const part of ['query', 'model get', 'check-tags', 'clients/query/GUIDE.md']) {
        assert.ok(bare.stderr.includes(part), bare.stderr);
    }
    for (const flag of ['--help', 'help']) {
        const help = await launch([flag], offline);
        assert.equal(help.status, 0);
        assert.equal(help.stdout, bare.stderr);
    }
    const ver = await launch(['--version'], offline);
    assert.equal(ver.status, 0);
    assert.equal(ver.stdout.trim(), manifest.version);
    for (const old of ['owners', '--dir', '--rev']) {
        const res = await launch([old], offline);
        assert.notEqual(res.status, 0);
        assert.match(res.stderr, /removed in 0\.3\.0.*v0\.2\.6/);
    }
    const unknown = await launch(['nope'], offline);
    assert.notEqual(unknown.status, 0);
    assert.match(unknown.stderr, /unknown command "nope"/);
    assert.match(unknown.stderr, /check-tags/);
    const tagsHelp = await launch(['check-tags', '--help'], offline);
    assert.equal(tagsHelp.status, 0);
    for (const flag of ['--repo', '--base', '--head', '--tags-file', '--map-dir']) {
        assert.ok(tagsHelp.stdout.includes(flag), tagsHelp.stdout);
    }
});

test('check-tags says when neither a tags file nor a project map is set up', async (t) => {
    const repo = await makeTempDir(t);
    await writeFile(join(repo, 'README.md'), 'empty\n');
    const git = initGitRepo(repo);
    git('add', '.');
    git('commit', '-m', 'init');
    const res = await launch(['check-tags', '--repo', repo, '--base', 'HEAD', '--head', 'HEAD'], offline);
    assert.equal(res.status, 0, res.stderr);
    const report = JSON.parse(res.stdout);
    assert.equal(report.status, 'clean');
    assert.match(report.note, /nothing is set up/);
});
