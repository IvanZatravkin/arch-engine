import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { summarizeGaps } from './gaps.mjs';
import { defaultBinary } from './locate.mjs';
import { checkTagRules } from './tag-rules.mjs';
import {
    SAMPLE_TAGS_YAML,
    ans,
    declItem,
    initGitRepo,
    makeFakeBinary,
    makeTempDir,
    tagItem,
    writeProject,
} from './tags-test-helpers.mjs';

const at = (file, line = 1) => ({ file, line, column: 1 });
const unread = (file) => ({
    provider: 'typescript',
    kind: 'uncaptured',
    detail: `${file} was not captured (too-large); its facts are missing`,
    location: at(file, 0),
});
const rustUse = { provider: 'rust', kind: 'unresolved-use', detail: 'cannot resolve', location: at('src/a.rs', 3) };

async function check(t, { head = [], base = [], tags = [], options = {} }) {
    const repo = await makeTempDir(t);
    await writeProject(repo, { tagsYaml: SAMPLE_TAGS_YAML });
    const added = declItem('new', 'src/a.rs', 'added', true);
    const fake = await makeFakeBinary(t, {
        BASE: { baseDecls: ans('baseDecls', [], base) },
        HEAD: { tags: ans('tags', tags), decls: ans('decls', [added], head) },
    });
    return checkTagRules({ repo, head: 'HEAD', base: 'BASE', binary: fake.binary, build: fake.build, ...options });
}

const incomplete = (report) =>
    Object.entries(report.checks)
        .filter(([, value]) => value && !value.complete)
        .map(([name]) => name);

test('a gap counts against the checks it can hide something from, and an unknown one against all', async (t) => {
    const usage = { provider: 'export-discovery', kind: 'not-collected', detail: 'usingFiles may be incomplete' };
    const elsewhere = { kind: 'not-collected', detail: 'Code tags in Go files are not read: 2.', provider: 'code-tags' };
    const exportsElsewhere = {
        kind: 'not-collected',
        detail: 'Exports in Go files are not listed: 2.',
        provider: 'export-discovery',
    };
    const clean = await check(t, { head: [rustUse, usage, elsewhere, exportsElsewhere], base: [rustUse] });
    assert.deepEqual(incomplete(clean), []);
    // The unresolved use hides neither the file nor what is new in it.
    assert.deepEqual(
        clean.errors.map((error) => [error.code, error.symbol]),
        [['missing-topic', 'added']],
    );

    const unknown = await check(t, {
        head: [{ provider: 'rust', kind: 'some-new-gap', detail: 'what is this' }],
        options: { rules: { duplicateHint: true }, excludeFolders: ['src'] },
    });
    assert.equal(unknown.status, 'unknown');
    assert.deepEqual(incomplete(unknown), ['unknownValues', 'missingTopic', 'untaggedFeature', 'duplicateHint']);

    const base = await check(t, { base: [unread('src/a.rs')] });
    assert.equal(base.status, 'unknown');
    assert.deepEqual(base.checks.missingTopic.notChecked, [
        { cause: 'Base: Source file not read (too-large)', file: 'src/a.rs' },
    ]);
});

test('an excluded folder lifts the duty to tag, not the check of the tags in it', async (t) => {
    const report = await check(t, {
        head: [unread('src/big.rs')],
        tags: [tagItem('t', 'src/a.rs', 'other', 'topic', 'nope', 'other')],
        options: { excludeFolders: ['./src/'], rules: { duplicateHint: true } },
    });
    assert.deepEqual(
        report.errors.map((error) => error.code),
        ['unknown-tag'],
    );
    assert.deepEqual(incomplete(report), ['unknownValues', 'untaggedFeature']);
    assert.equal(report.checks.missingTopic.excluded, 2);
    await assert.rejects(check(t, { options: { excludeFolders: ['../x'] } }), /not a folder inside the repository/);
    await assert.rejects(check(t, { options: { base: ':staged' } }), /base must be a commit/);
});

test('the summary has one line per cause and counts a repeated row once', () => {
    const limits = [unread('a.ts'), unread('b.ts'), unread('a.ts'), rustUse];
    assert.deepEqual(
        summarizeGaps(limits).map((row) => [row.cause, row.count, row.files]),
        [
            ['Source file not read (too-large)', 2, ['a.ts', 'b.ts']],
            ['unresolved-use', 1, ['src/a.rs']],
        ],
    );
});

test(':staged in a commit hook reads the index of that commit', async (t) => {
    const binary = defaultBinary();
    const repo = await makeTempDir(t);
    await writeProject(repo, {
        tagsYaml: SAMPLE_TAGS_YAML,
        sourceFiles: { 'a.ts': '\n', 'b.ts': '\n' },
    });
    const git = initGitRepo(repo);
    git('add', '.');
    git('commit', '-m', 'base');
    await writeFile(join(repo, 'a.ts'), 'export function committed() {}\n');
    await writeFile(join(repo, 'b.ts'), 'export function onlyStaged() {}\n');
    git('add', 'b.ts');
    const out = join(repo, '.git/hook-report.json');
    const script = join(repo, '.git/hook-check.mjs');
    const rules = pathToFileURL(fileURLToPath(new URL('./tag-rules.mjs', import.meta.url))).href;
    await writeFile(
        script,
        `import { writeFileSync } from 'node:fs';
import { checkTagRules } from ${JSON.stringify(rules)};
const report = await checkTagRules({ repo: ${JSON.stringify(repo)}, head: ':staged', base: 'HEAD', binary: ${JSON.stringify(binary)} });
writeFileSync(${JSON.stringify(out)}, JSON.stringify(report.errors.map((error) => error.symbol)));
`,
    );
    const hook = join(repo, '.git/hooks/pre-commit');
    await writeFile(hook, `#!/bin/sh\nexec "${process.execPath}" "${script}"\n`);
    await chmod(hook, 0o755);
    execFileSync('git', ['commit', '-m', 'partial', '--', 'a.ts'], { cwd: repo, stdio: 'pipe' });
    assert.deepEqual(JSON.parse(await readFile(out, 'utf8')), ['committed']);
});

test('a root tsconfig that cannot be read makes the check unknown and names the file', async (t) => {
    const binary = defaultBinary();
    const repo = await makeTempDir(t);
    await writeProject(repo, { tagsYaml: SAMPLE_TAGS_YAML, sourceFiles: { 'a.ts': 'export function a() {}\n' } });
    await symlink('elsewhere.json', join(repo, 'tsconfig.json'));
    const git = initGitRepo(repo);
    git('add', '.');
    const report = await checkTagRules({ repo, head: ':working', binary });
    assert.equal(report.status, 'unknown');
    assert.match(JSON.stringify(report.checks.unknownValues.notChecked), /tsconfig\.json/);
});
