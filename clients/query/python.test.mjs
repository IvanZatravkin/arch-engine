// Python answers through the client: one scratch repository with two real commits, the real program.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { query } from './builder.mjs';
import { defaultBinary } from './locate.mjs';
import { run } from './run.mjs';
import { initGitRepo, makeTempDir } from './tags-test-helpers.mjs';

const binary = defaultBinary();

const FIRST = {
    'pkg/__init__.py': 'from pkg.rules import score\n',
    'pkg/rules.py': 'def score(value):\n    return value\n',
};
const SECOND = {
    'pkg/rules.py': '# @topic scoring\ndef score(value):\n    doubled = value * 2\n    return doubled\n',
    'app.py': 'from pkg import score\n\nfirst = score(1)\nsecond = score(2)\n',
};
// coverage.py JSON report, format 3: line 4 of score is missed, lines 2 and 3 ran.
const COVERAGE = {
    meta: { format: 3, branch_coverage: false, show_contexts: false },
    files: {
        'pkg/rules.py': {
            executed_lines: [2, 3],
            missing_lines: [4],
            functions: { score: { executed_lines: [2, 3], missing_lines: [4] } },
        },
    },
};
// py-spy raw text: three samples end in score, one in a native frame with no path.
const PROFILE = ['main (app.py:3);score (pkg/rules.py:3) 3', 'main (app.py:4);_sleep 1', ''].join('\n');

async function repository(t) {
    const repo = await makeTempDir(t);
    const git = initGitRepo(repo);
    const write = async (files) => {
        for (const [file, text] of Object.entries(files)) {
            await mkdir(join(repo, dirname(file)), { recursive: true });
            await writeFile(join(repo, file), text);
        }
    };
    await write(FIRST);
    git('add', '-A');
    git('commit', '-qm', 'first');
    const base = git('rev-parse', 'HEAD');
    await write(SECOND);
    git('add', '-A');
    git('commit', '-qm', 'second');
    return { repo, base, head: git('rev-parse', 'HEAD') };
}

test('Python tags, callers, coverage and profile samples are exact', { timeout: 120_000 }, async (t) => {
    const { repo, base, head } = await repository(t);
    const outside = await makeTempDir(t);
    const coveragePath = join(outside, 'coverage.json');
    const profilePath = join(outside, 'profile.txt');
    await writeFile(coveragePath, JSON.stringify(COVERAGE));
    await writeFile(profilePath, PROFILE);

    const {
        results: [tags, users, coverage, profile],
    } = await run(
        {
            repo,
            head,
            base,
            pythonCoverage: { path: coveragePath, root: repo, revision: head },
            pythonProfile: { path: profilePath, root: repo, revision: head },
        },
        [
            { id: 'tags', query: query().extensions({ kind: 'code-tag' }) },
            {
                id: 'users',
                query: query().files('pkg/rules.py').declarations({ name: 'score' }).sources({ kind: 'calls' }),
            },
            { id: 'coverage', query: query().extensions({ kind: 'python-coverage-by-function' }) },
            { id: 'profile', query: query().extensions({ kind: 'python-profile-by-function' }) },
        ],
        { binary },
    );

    for (const answer of [tags, users, coverage]) assert.deepEqual(answer.limits, []);
    assert.deepEqual(
        profile.limits.map((limit) => limit.detail),
        ['1 of 4 Python profile samples belong to no one captured function.'],
    );

    assert.deepEqual(
        tags.items.map((item) => ({
            file: item.location.file,
            symbol: item.attrs.symbol,
            dimension: item.attrs.dimension,
            value: item.attrs.value,
            tagLine: item.attrs.tagLine,
        })),
        [{ file: 'pkg/rules.py', symbol: 'score', dimension: 'topic', value: 'scoring', tagLine: 1 }],
    );

    assert.deepEqual(users.items.map((item) => `${item.location.file}:${item.location.line}`).sort(), [
        'app.py:3',
        'app.py:4',
    ]);

    assert.equal(coverage.items.length, 1);
    assert.equal(coverage.items[0].name, 'score');
    assert.equal(coverage.items[0].attrs.coveredLines, 2);
    assert.equal(coverage.items[0].attrs.missingLines, 1);

    assert.equal(profile.items.length, 1);
    assert.equal(profile.items[0].name, 'score');
    assert.equal(profile.items[0].attrs.samples, 3);
    assert.equal(profile.items[0].attrs.totalSamples, 4);
    assert.equal(profile.items[0].attrs.unattributedSamples, 1);
});
