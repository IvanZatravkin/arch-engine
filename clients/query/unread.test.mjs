// What was not read never looks like a pass. One scratch repository, real Git and the real binary.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { query } from './builder.mjs';
import { defaultBinary } from './locate.mjs';
import { analyzeFeatureRemoval } from './remove-feature.mjs';
import { run } from './run.mjs';
import { checkTagRules } from './tag-rules.mjs';
import { initGitRepo, makeTempDir } from './tags-test-helpers.mjs';

const binary = defaultBinary();

const ARROW = 'export const NAME = () => 1;\n';
const arrow = (name) => ARROW.replace('NAME', name);

/** One scratch repository, reset to its only commit before each step. */
async function scratchRepository(t) {
    const repo = await makeTempDir(t);
    const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
    const write = async (file, text) => {
        await mkdir(dirname(join(repo, file)), { recursive: true });
        await writeFile(join(repo, file), text);
    };
    initGitRepo(repo);
    await write('.gitignore', 'ignored.ts\n');
    await write('.archlens/tags.yaml', 'topics:\n  - id: ok\n');
    git('add', '-A');
    git('commit', '-qm', 'base');
    // A fresh index, so that no step inherits another's flags, also after a failure.
    t.beforeEach(async () => {
        await rm(join(repo, '.git/index'), { force: true });
        git('reset', '-q', '--hard');
        git('clean', '-qfdx');
    });
    const check = (head) => checkTagRules({ repo, head, base: 'HEAD', binary });
    return { repo, git, write, check };
}

const missing = (report) =>
    report.errors.filter((error) => error.code === 'missing-topic').map((error) => `${error.file}:${error.symbol}`);

test('what Git or arch-engine did not read is not reported as clean', { timeout: 120_000 }, async (t) => {
    const { repo, git, write, check } = await scratchRepository(t);

    await t.test('ignore rules that exist only in the index count', async () => {
        git('update-index', '--skip-worktree', '.gitignore');
        await rm(join(repo, '.gitignore'));
        await write('ignored.ts', arrow('ignored'));
        const reply = await run(
            { repo, head: ':working', texts: ['ignored.ts'] },
            [{ id: 'files', query: query().repositoryFiles('**') }],
            { binary },
        );
        assert.deepEqual(reply.texts, {});
        assert.deepEqual(missing(await check(':working')), []);
    });

    await t.test('an ignore file Git cannot read stops the capture, whatever its name', async () => {
        const rules = join(await makeTempDir(t), 'omit.rules');
        await writeFile(rules, 'omitted.ts\n');
        await write('omitted.ts', arrow('omitted'));
        git('config', 'core.excludesFile', rules);
        await chmod(rules, 0o000);
        try {
            await assert.rejects(
                run(
                    { repo, head: ':working', texts: ['omitted.ts'] },
                    [{ id: 'files', query: query().repositoryFiles('**') }],
                    {
                        binary,
                    },
                ),
                /unable to access '.*omit\.rules'/,
            );
        } finally {
            git('config', '--unset', 'core.excludesFile');
        }
    });

    await t.test('a present file is read from disk whatever the index flags say', async () => {
        for (const [file, flag] of [
            ['skipped.ts', '--skip-worktree'],
            ['assumed.ts', '--assume-unchanged'],
        ]) {
            await write(file, `// @topic ok\n${arrow(file.slice(0, -3))}`);
            git('add', file);
            git('update-index', flag, file);
            await write(file, arrow(file.slice(0, -3)));
        }
        const before = git('ls-files', '-v');
        assert.deepEqual(missing(await check(':working')), ['assumed.ts:assumed', 'skipped.ts:skipped']);
        assert.equal(git('ls-files', '-v'), before, 'the flags of the real index changed');
    });

    await t.test('functions behind wrappers count, and an unrecognised value is a named gap', async () => {
        await write(
            'wrapped.ts',
            [
                'export const s = (() => 1) satisfies () => number;',
                'export const a = (() => 1) as () => number;',
                'export const n = (() => 1)!;',
                'export const c = <() => number>(() => 1);',
                'export const value = [1, 2].length > 1 ? 1 : 2;',
                'export const unclear = globalThis.handler;',
                '',
            ].join('\n'),
        );
        await write('fallback.ts', 'export default () => 1;\n');
        await write('tagged.ts', '// @topic ok\nexport default () => 2;\n');
        const named = {
            paren: '(f)',
            as: 'f as () => number',
            satisfies: 'f satisfies () => number',
            bang: 'f!',
            assertion: '<() => number>f',
        };
        for (const [file, expression] of Object.entries(named)) {
            await write(`${file}.ts`, `const f = () => 1;\nexport default ${expression};\n`);
        }
        git('add', '-A');
        const report = await check(':staged');
        assert.deepEqual(missing(report).sort(), [
            'as.ts:f',
            'assertion.ts:f',
            'bang.ts:f',
            'fallback.ts:default',
            'paren.ts:f',
            'satisfies.ts:f',
            'wrapped.ts:a',
            'wrapped.ts:c',
            'wrapped.ts:n',
            'wrapped.ts:s',
        ]);
        assert.deepEqual(
            report.checks.missingTopic.notChecked.map((gap) => `${gap.file}:${gap.symbol}`),
            ['wrapped.ts:unclear'],
        );
    });
});

test('a gap in what was read stays visible in the answers', { timeout: 120_000 }, async (t) => {
    const { repo, git, write, check } = await scratchRepository(t);

    await t.test('a folder Git cannot open is a gap with its name', async () => {
        await write('a.ts', `// @topic ok\n${arrow('a')}`);
        git('add', 'a.ts');
        await write('hidden/unseen.ts', arrow('unseen'));
        await chmod(join(repo, 'hidden'), 0o000);
        try {
            const report = await check(':working');
            assert.equal(report.status, 'unknown');
            assert.ok(report.checks.missingTopic.notChecked.some((gap) => gap.file === 'hidden'));
        } finally {
            await chmod(join(repo, 'hidden'), 0o755);
        }
    });

    await t.test('files left out by folder rule are named', async () => {
        await write('build/src/format.ts', '// @topic nope\nexport const f = 1;\n');
        await write('src/build/format.ts', '// @topic nope\nexport const f = 1;\n');
        git('add', '-A');
        const report = await check(':staged');
        assert.deepEqual(report.leftOutByFolder, ['build/src/format.ts']);
        assert.ok(
            report.errors.some(
                (error) =>
                    error.code === 'unknown-tag' && error.file === 'src/build/format.ts' && error.value === 'nope',
            ),
        );
    });

    await t.test('a caller that was not read leaves the usage count incomplete', async () => {
        await write('a.ts', 'export function f() {}\n');
        await write('b.ts', 'import { f } from "./a";\nf();\n');
        const usage = async () => {
            git('add', '-A');
            const reply = await run(
                { repo, head: ':staged' },
                [{ id: 'exports', query: query().extensions({ kind: 'export-index' }) }],
                { binary },
            );
            const { usingFiles, usingFilesComplete } = reply.results[0].items.find((row) => row.name === 'f').attrs;
            return [usingFiles, usingFilesComplete];
        };
        assert.deepEqual(await usage(), [1, true]);
        await write('b.ts', `import { f } from "./a";\nf();\n${' '.repeat(2_100_000)}`);
        assert.deepEqual(await usage(), [0, false]);
    });

    await t.test('an import a nested tsconfig maps is not taken to leave the repository', async () => {
        await write('p/tsconfig.json', '{"compilerOptions":{"baseUrl":".","paths":{"@p/*":["*"]}}}\n');
        await write('p/c.ts', 'export function f() {}\n');
        await write('p/feature.ts', '// @feature fx\n\nimport { f } from "./c";\nf();\n');
        await write('p/other.ts', 'import { f } from "@p/c";\nf();\n');
        await write('.archlens/project-map/fx.yaml', 'id: fx\nstatus: planned\n');
        git('add', '-A');
        const report = await analyzeFeatureRemoval({ repo, head: ':staged' }, 'fx', { binary });
        assert.deepEqual(
            report.onlyObservedUsers.map((user) => [user.file, user.complete]),
            [['p/c.ts', false]],
        );
    });
});

test('an interrupted run leaves no private copy behind', { timeout: 120_000 }, async (t) => {
    const { repo, write } = await scratchRepository(t);
    await write('untracked.ts', arrow('untracked'));
    const tools = await makeTempDir(t);
    const scratch = await makeTempDir(t);
    const mark = join(tools, 'writing');
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    await writeFile(
        join(tools, 'git'),
        `#!/bin/sh\nfor a in "$@"; do [ "$a" = write-tree ] && { touch '${mark}'; exec sleep 60; }; done\nexec '${real}' "$@"\n`,
        { mode: 0o755 },
    );
    for (const signal of ['SIGINT', 'SIGTERM']) {
        await rm(mark, { force: true });
        const files = JSON.stringify(query().repositoryFiles('**'));
        const args = [
            '-c',
            'umask 000; exec "$0" "$@"',
            binary,
            'query',
            '--repo',
            '.',
            '--head',
            ':working',
            '--query',
            files,
        ];
        const child = spawn('sh', args, {
            cwd: repo,
            env: { ...process.env, PATH: `${tools}:${process.env.PATH}`, TMPDIR: scratch },
            stdio: 'ignore',
        });
        const closed = once(child, 'close');
        while (!existsSync(mark) && child.exitCode === null) await delay(20);
        const [folder] = await readdir(scratch);
        assert.equal((await stat(join(scratch, folder))).mode & 0o777, 0o700);
        child.kill(signal);
        assert.equal((await closed)[1], signal);
        assert.deepEqual(await readdir(scratch), []);
    }
});
