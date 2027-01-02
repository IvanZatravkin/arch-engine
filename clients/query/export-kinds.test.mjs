import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { defaultBinary } from './locate.mjs';
import { checkTagRules } from './tag-rules.mjs';
import { SAMPLE_MAP, SAMPLE_TAGS_YAML, initGitRepo, makeTempDir, writeProject } from './tags-test-helpers.mjs';

const binary = defaultBinary();

const BASE = 'export function ladle() {}\nexport const whisk = () => 1;\n';

// One declaration per line, so that the three counts can be held against the list.
const FUNCTIONS = {
    brewed: 'export const brewed = steep();',
    aliased: 'export const aliased = steep;',
    either: 'export const either = Date.now() ? steep() : undefined;',
    handlers: 'export const { pour, spill } = { pour: () => 1, spill: 2 };',
    later: 'export let later: () => void;',
    chosen: 'export const chosen = (Date.now() ? steep : measure);',
    invoked: 'export const invoked = (() => steep)();',
};
const VALUES = [
    'export const poured = measure();',
    "export const label = 'tea';",
    'export const table = { cups: 2 };',
    'export const pot = new Map();',
    'export const { cups, spoons } = { cups: 1, spoons: 2 };',
    'export type Leaf = () => void;',
    'export interface Strainer { (): void }',
    'export enum Roast { Dark }',
];
const UNDECIDED = {
    imported: "export const imported = fromElsewhere('x');",
    loose: 'export let loose;',
    built: "export const built = new Function('return 1');",
    shelf: 'export namespace shelf {}',
};
const HELPERS = `import { fromElsewhere } from 'not-installed';
function steep() { return () => 1; }
function measure() { return { grams: 2 }; }
`;
const RUST =
    'pub const HOOK: fn() = noop;\npub const LIMIT: u8 = 4;\npub const MODE: Mode = Mode::Fast;\nfn noop() {}\n';

async function scratch(t) {
    const repo = await makeTempDir(t);
    await writeProject(repo, {
        tagsYaml: SAMPLE_TAGS_YAML,
        sourceFiles: { 'old.ts': BASE },
    });
    const git = initGitRepo(repo);
    git('add', '.');
    git('commit', '-m', 'base');
    return {
        repo,
        git,
        check: () => checkTagRules({ repo, head: ':staged', base: 'HEAD', binary }),
    };
}

test('a moved file brings no new export, and another name for one declares nothing', async (t) => {
    const { repo, git, check } = await scratch(t);
    // Moved as it is, then moved and changed.
    await mkdir(join(repo, 'kitchen'));
    git('mv', 'old.ts', 'kitchen/tools.ts');
    await writeFile(join(repo, 'again.ts'), "export { ladle as scoop } from './kitchen/tools';\n");
    git('add', '.');
    assert.deepEqual((await check()).errors, []);
    await writeFile(join(repo, 'kitchen/tools.ts'), `${BASE}export function sieve() {}\n`);
    git('add', '.');
    assert.deepEqual(
        (await check()).errors.map((error) => error.symbol),
        ['sieve'],
    );
});

test('every new export is a function, not a function, or named as not checked', async (t) => {
    const { repo, git, check } = await scratch(t);
    const lines = [...Object.values(FUNCTIONS), ...VALUES, ...Object.values(UNDECIDED)];
    await writeFile(join(repo, 'new.ts'), `${HELPERS}${lines.join('\n')}\n`);
    await mkdir(join(repo, 'src'));
    await writeFile(join(repo, 'Cargo.toml'), '[package]\nname = "kettle"\nversion = "0.1.0"\nedition = "2021"\n');
    await writeFile(join(repo, 'src/lib.rs'), RUST);
    git('add', '.');
    const report = await check();
    const symbols = (rows) => rows.map((row) => row.symbol).sort();
    assert.deepEqual(symbols(report.errors), [
        'HOOK',
        'aliased',
        'brewed',
        'chosen',
        'either',
        'invoked',
        'later',
        'pour',
    ]);
    assert.deepEqual(symbols(report.checks.missingTopic.notChecked), ['MODE', 'built', 'imported', 'loose', 'shelf']);
    // A script tells the unresolved calls apart from everything else.
    assert.deepEqual(symbols(report.checks.missingTopic.notChecked.filter((row) => row.code === 'undecided-call')), [
        'imported',
    ]);
    assert.equal(report.checks.missingTopic.notChecked.filter((row) => row.code === 'undecided-export').length, 4);
    const { newExportedDeclarations, newExportedNonFunctions, newExportedUndecided } = report.stats;
    assert.equal(newExportedDeclarations, Object.keys(FUNCTIONS).length + 1);
    assert.equal(newExportedUndecided, Object.keys(UNDECIDED).length + 1);
    // Names, not lines: `cups` and `spoons` count apart, `spill` and `LIMIT` join them, the two types do not count.
    assert.equal(newExportedNonFunctions, 9);
    assert.equal(report.status, 'violation');
});

const SHADER = `// @feature skill-tree
// @topic no-such-topic
fn pulse() -> f32 { return SCALE; }
`;

test('a shader that cannot be parsed hides no tags, but does hide duplicates', async (t) => {
    const { repo, git } = await scratch(t);
    const mapFiles = { 'skill-tree.yaml': SAMPLE_MAP['skill-tree.yaml'] };
    await writeProject(repo, { mapFiles, sourceFiles: { 'glow.wgsl': SHADER } });
    git('add', '.');
    const report = await checkTagRules({
        repo,
        head: ':staged',
        base: 'HEAD',
        binary,
        rules: { duplicateHint: true },
    });
    // The feature counts as tagged and the unknown topic is found.
    assert.deepEqual(
        report.errors.map((error) => error.code),
        ['unknown-tag'],
    );
    const complete = Object.fromEntries(Object.entries(report.checks).map(([name, check]) => [name, check.complete]));
    assert.deepEqual(complete, {
        unknownValues: true,
        missingTopic: true,
        untaggedFeature: true,
        duplicateHint: false,
    });
});

const WAVE = 'const {wave}={wave:()=>1};\n';
const PAIR = 'const {wave,tide}={wave:()=>1,tide:()=>2};\n';
const CLASS = 'class Wave {}\n';

// Each row: the file at the base (if any), at the head, where it is then, and the names that owe a topic.
const NAMES = [
    {
        file: 'added.ts',
        base: `${PAIR}export {wave};\n`,
        head: `${PAIR}export {wave,tide};\n`,
        owes: ['tide'],
    },
    {
        file: 'moved.ts',
        base: `${PAIR}export {wave};\n// moved\n`,
        to: 'arrived.ts',
        head: `${PAIR}export {wave,tide};\n// moved\n`,
        owes: ['tide'],
    },
    { file: 'default.ts', head: `${WAVE}export default wave;\n`, owes: ['wave'] },
    { file: 'default.js', head: `${WAVE}export default wave;\n`, owes: ['wave'] },
    {
        file: 'asDefault.ts',
        head: `${WAVE}export {wave as default};\n`,
        owes: ['wave'],
    },
    {
        file: 'panel.tsx',
        head: 'const {Panel}={Panel:()=> <div/>};\nexport default Panel;\n',
        owes: ['Panel'],
    },
    {
        file: 'value.ts',
        base: `${CLASS}export type {Wave};\n`,
        head: `${CLASS}export {Wave};\n`,
        owes: ['Wave'],
    },
    {
        file: 'typed.ts',
        base: `${CLASS}export {Wave};\n`,
        head: `${CLASS}export type {Wave};\n`,
        owes: [],
    },
    {
        file: 'typeOnly.ts',
        head: `${CLASS}function tide() {}\nexport type {Wave, tide};\n`,
        owes: [],
    },
    {
        file: 'hidden.ts',
        head: 'const wave=()=>1;\nexport const play:{length:number}=wave;\n',
        owes: ['play'],
    },
    {
        file: 'spaced.ts',
        base: 'export const {wave}={wave:()=>1};\n',
        head: 'export const { wave } = {wave:()=>1};\n',
        owes: [],
    },
    {
        file: 'number.ts',
        head: 'const {wave,n}={wave:()=>1,n:1};\nexport {n};\n',
        owes: [],
    },
    {
        file: 'memo.ts',
        head: 'function memo(){return 3}\nexport const n=memo();\n',
        owes: [],
    },
];

test('the check judges each exported name, however it is written', async (t) => {
    const { repo, git, check } = await scratch(t);
    for (const row of NAMES) if (row.base) await writeFile(join(repo, row.file), row.base);
    git('add', '.');
    git('commit', '-m', 'names');
    for (const row of NAMES) {
        if (row.to) git('mv', row.file, row.to);
        await writeFile(join(repo, row.to ?? row.file), row.head);
    }
    git('add', '.');
    const report = await check();
    const owed = NAMES.flatMap((row) => row.owes.map((name) => `${row.to ?? row.file} ${name}`));
    assert.deepEqual(report.errors.map((error) => `${error.file} ${error.symbol}`).sort(), owed.sort());
    assert.deepEqual(report.checks.missingTopic.notChecked, []);
});
