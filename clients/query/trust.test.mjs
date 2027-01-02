import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { analyzeFeatureRemoval } from './remove-feature.mjs';
import { checkTagRules } from './tag-rules.mjs';
import { loadTagRegistry, queryTags } from './tags.mjs';
import { SAMPLE_TAGS_YAML, makeFakeBinary, makeTempDir, writeProject } from './tags-test-helpers.mjs';

const node = (id, status) => `id: ${id}\ntype: feature\nstatus: ${status}\n`;

test('absolute tag paths are read as given, and a named path that is missing is an error', async (t) => {
    const repo = await makeTempDir(t);
    await writeProject(repo, { tagsYaml: SAMPLE_TAGS_YAML, mapFiles: { 'kite.yaml': node('kite', 'done') } });
    const fake = await makeFakeBinary(t, {});
    const engine = { repo, head: 'HEAD', binary: fake.binary, build: fake.build };
    const registry = await loadTagRegistry({
        ...engine,
        tagsFile: join(repo, '.archlens/tags.yaml'),
        mapDir: join(repo, '.archlens/project-map'),
    });
    assert.ok(registry.dimensions.topic.entries.length > 0);
    assert.deepEqual(
        registry.dimensions.feature.entries.map((entry) => entry.id),
        ['kite'],
    );
    await assert.rejects(
        loadTagRegistry({ ...engine, tagsFile: 'no-tags.yaml' }),
        /tagsFile "no-tags.yaml" does not exist/,
    );
    await assert.rejects(loadTagRegistry({ ...engine, mapDir: join(repo, 'no-map') }), /mapDir .* does not exist/);
    await assert.rejects(loadTagRegistry({ ...engine, tagsFile: '../tags.yaml' }), /must be inside the repository/);
    await assert.rejects(
        analyzeFeatureRemoval({ repo, head: 'HEAD' }, 'kite', { mapDir: 'no-map', ...engine }),
        /mapDir "no-map" does not exist/,
    );
});

test('a map id defined twice keeps the tag verdict from being clean', async (t) => {
    const repo = await makeTempDir(t);
    // The unfinished entry sorts first and hides the finished, untagged one.
    await writeProject(repo, {
        mapFiles: { 'a-kite.yaml': node('kite', 'not_done'), 'b-kite.yaml': node('kite', 'done') },
    });
    const fake = await makeFakeBinary(t, {});
    const report = await checkTagRules({ repo, head: 'HEAD', binary: fake.binary, build: fake.build });
    assert.equal(report.status, 'unknown');
    assert.match(report.limits.find((limit) => limit.kind === 'map-warning').detail, /Duplicate map node id "kite"/);
});

test('a state that changed between the tag list and the code stops the check', async (t) => {
    const repo = await makeTempDir(t);
    await writeProject(repo, { mapFiles: { 'kite.yaml': node('kite', 'done') } });
    const fake = await makeFakeBinary(t, { ':working': { snapshot: 'a'.repeat(40) } });
    // The fake names one tree for every read of a head, so the first read is made by another one.
    const first = await makeFakeBinary(t, { ':working': { snapshot: 'b'.repeat(40) } });
    const registry = await loadTagRegistry({ repo, head: ':working', binary: first.binary, build: first.build });
    await assert.rejects(
        queryTags({ repo, head: ':working' }, registry, { binary: fake.binary, build: fake.build }),
        /The tag list was read from b{40}, the code from a{40}\. Run the check again\./,
    );
});
