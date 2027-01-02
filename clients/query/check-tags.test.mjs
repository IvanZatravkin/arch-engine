import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { classifyGap } from './gaps.mjs';
import { defaultExcludePaths, languageForFile } from './tag-rules-helpers.mjs';
import { CODE_FILE_GLOBS } from './tags.mjs';
import {
    BUILD,
    SAMPLE_TAGS_YAML,
    ans,
    makeFakeBinary,
    makeTempDir,
    tagItem,
    writeProject,
} from './tags-test-helpers.mjs';

async function makeRunner(t) {
    const dir = await makeTempDir(t, 'arch-engine-check-tags-main-');
    const runner = join(dir, 'run-main.mjs');
    const moduleUrl = new URL('./check-tags.mjs', import.meta.url).href;
    await writeFile(
        runner,
        `import { main } from ${JSON.stringify(moduleUrl)};\nprocess.exitCode = await main(process.argv.slice(2));\n`,
    );
    return runner;
}

async function makeCommandBinary(t, answers) {
    const fake = await makeFakeBinary(t, answers);
    const dir = await makeTempDir(t, 'arch-engine-check-tags-program-');
    const binary = join(dir, 'arch-engine');
    const wrapper = `#!/usr/bin/env node
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
if (process.argv[2] === 'query' && process.argv[3] === '--help') {
    process.stdout.write('Batch build ' + ${JSON.stringify(BUILD)} + '\\n');
} else {
    const result = spawnSync(${JSON.stringify(fake.binary)}, process.argv.slice(2), {
        input: fs.readFileSync(0),
        encoding: 'utf8',
    });
    process.stdout.write(result.stdout ?? '');
    process.stderr.write(result.stderr ?? '');
    process.exitCode = result.status ?? 1;
}
`;
    await writeFile(binary, wrapper, { mode: 0o755 });
    return binary;
}

function runMain(runner, binary, args) {
    const env = { ...process.env };
    if (binary) env.ARCH_ENGINE_BINARY = binary;
    else delete env.ARCH_ENGINE_BINARY;
    return spawnSync(process.execPath, [runner, ...args], { encoding: 'utf8', env });
}

async function fixture(t, answers) {
    const repo = await makeTempDir(t, 'arch-engine-check-tags-repo-');
    await writeProject(repo, { tagsYaml: SAMPLE_TAGS_YAML });
    return { repo, runner: await makeRunner(t), binary: await makeCommandBinary(t, answers) };
}

const optionsFor = (repo) => ['--repo', repo, '--base', 'BASE', '--head', 'HEAD'];

test('Python is checked, while the named test files are exempt from tagging duties', () => {
    assert.ok(CODE_FILE_GLOBS.includes('**/*.py'));
    assert.equal(languageForFile('src/score.py'), 'python');
    for (const file of ['src/test_score.py', 'src/score_test.py', 'src/conftest.py']) {
        assert.equal(defaultExcludePaths(file), true, file);
    }
    for (const file of ['src/score.py', 'test_lab/model.py']) assert.equal(defaultExcludePaths(file), false, file);
    assert.deepEqual(
        classifyGap({
            provider: 'python',
            kind: 'not-collected',
            detail: 'Python facts were not collected',
            location: { file: 'src/score.py', line: 2, column: 1 },
        }).affects,
        ['unknownValues', 'missingTopic', 'untaggedFeature', 'duplicateHint'],
    );
});

test('check-tags returns 0 for a complete clean report', async (t) => {
    const { repo, runner, binary } = await fixture(t, {});
    const result = runMain(runner, binary, optionsFor(repo));
    assert.equal(result.status, 0);
    assert.equal(result.stderr, '');
    assert.equal(JSON.parse(result.stdout).status, 'clean');
});

test('check-tags returns 1 for an unknown tag in an excluded Python test file', async (t) => {
    const answers = {
        '*': {
            tags: ans('tags', [
                tagItem('bad', 'src/test_score.py', 'score', 'topic', 'missing', 'score', { language: 'python' }),
            ]),
        },
    };
    const { repo, runner, binary } = await fixture(t, answers);
    const result = runMain(runner, binary, optionsFor(repo));
    assert.equal(result.status, 1);
    assert.equal(JSON.parse(result.stdout).status, 'violation');
    assert.deepEqual(JSON.parse(result.stdout).errors.map((error) => error.code), ['unknown-tag']);
});

test('check-tags returns 2 for an unknown report and keeps its JSON verdict', async (t) => {
    const gap = {
        provider: 'python',
        kind: 'not-collected',
        detail: 'Python facts were not collected',
        location: { file: 'src/score.py', line: 2, column: 1 },
    };
    const { repo, runner, binary } = await fixture(t, { '*': { tags: ans('tags', [], [gap]) } });
    const result = runMain(runner, binary, optionsFor(repo));
    assert.equal(result.status, 2);
    assert.equal(JSON.parse(result.stdout).status, 'unknown');
});

test('check-tags rejects missing and unknown options with code 2 and no JSON', async (t) => {
    const runner = await makeRunner(t);
    const missing = runMain(runner, undefined, ['--repo', '.', '--base', 'HEAD']);
    assert.equal(missing.status, 2);
    assert.equal(missing.stdout, '');
    assert.match(missing.stderr, /Missing required option --head/);
    const unknown = runMain(runner, undefined, ['--repo', '.', '--base', 'HEAD', '--head', 'HEAD', '--other']);
    assert.equal(unknown.status, 2);
    assert.equal(unknown.stdout, '');
    assert.match(unknown.stderr, /Unknown option/);
});

test('check-tags returns 2 with a diagnostic and no JSON when the program is missing', async (t) => {
    const repo = await makeTempDir(t, 'arch-engine-check-tags-repo-');
    const runner = await makeRunner(t);
    const result = runMain(runner, join(repo, 'missing-program'), optionsFor(repo));
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /program not found/);
});
