import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ts = { ...require('typescript/ast'), ...require('typescript/ast/is') };
const { API } = require('typescript/sync');

const HERE = new URL('.', import.meta.url);
const RULES = [
    [
        ['fs', 'node:fs', 'fs/promises', 'node:fs/promises'],
        'The query client reads no disk: text comes from the engine reply (run texts).',
    ],
    [
        ['child_process', 'node:child_process'],
        'Git and other processes run only in the engine; the client calls run().',
    ],
];
// locate.mjs asks whether the program is there.
const ALLOWED = { 'locate.mjs': ['node:fs'] };
const isExempt = (file) => file === 'run.mjs' || file.endsWith('.test.mjs') || file.endsWith('test-helpers.mjs');

// The node that names a module: after `import` and `export … from`, and the argument of `import()` and `require()`.
function specifier(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
    if (!ts.isCallExpression(node)) return undefined;
    const { expression } = node;
    const loads = expression.kind === ts.SyntaxKind.ImportKeyword || expression.text === 'require';
    return loads ? node.arguments[0] : undefined;
}

// The modules that the source names with a literal.
function modules(file, source) {
    const api = new API();
    const parsed = api.createSourceFile(fileURLToPath(new URL(file, HERE)), source);
    const named = [];
    const visit = (node) => {
        const name = specifier(node)?.text;
        if (name !== undefined) named.push(name);
        node.forEachChild(visit);
    };
    try {
        visit(parsed.sourceFile);
        return named;
    } finally {
        parsed.dispose();
        api.close();
    }
}

function refused(file, source) {
    if (isExempt(file)) return [];
    return modules(file, source).flatMap((name) =>
        RULES.filter(([forbidden]) => forbidden.includes(name) && !ALLOWED[file]?.includes(name)).map(
            ([, message]) => `${file} imports ${name}. ${message}`,
        ),
    );
}

test('the client reads no files and starts no process outside run.mjs', () => {
    const files = readdirSync(HERE).filter((file) => file.endsWith('.mjs'));
    assert.ok(files.includes('tags.mjs') && files.includes('locate.mjs'));
    assert.deepEqual(
        files.flatMap((file) => refused(file, readFileSync(new URL(file, HERE), 'utf8'))),
        [],
    );

    const both = "import { readFile } from 'node:fs/promises';\nimport { spawn } from 'child_process';\n";
    assert.equal(refused('tags.mjs', both).length, 2);
    assert.equal(refused('locate.mjs', both).length, 2);
    assert.equal(refused('tags.mjs', "const fs = await import('node:fs');").length, 1);
    assert.equal(refused('tags.mjs', "import x from /* comment */ 'node:fs';").length, 1);
    assert.equal(refused('tags.mjs', "import { readFile } from 'fs/promises';").length, 1);
});

// What each program in bin/ uses of Node. A new file there needs an entry.
const BIN = new URL('../../bin/', HERE);
const USED_BY_BIN = {
    'arch-engine.mjs': ['node:child_process', 'node:fs'],
    'model.mjs': [
        'node:child_process',
        'node:crypto',
        'node:fs',
        'node:fs/promises',
        'node:os',
        'node:path',
        'node:stream/promises',
        'node:util',
    ],
};
const NETWORK = ['http', 'https', 'http2', 'net', 'tls', 'dgram'].flatMap((name) => [name, `node:${name}`]);

function usesNetwork(file, source) {
    return /\bfetch\(/.test(source) || modules(file, source).some((name) => NETWORK.includes(name));
}

test('the programs in bin/ use the listed Node modules, and only `model get` the network', () => {
    const programs = readdirSync(BIN).filter((file) => file.endsWith('.mjs'));
    const source = (folder, file) => readFileSync(new URL(file, folder), 'utf8');
    const used = programs.map((file) => {
        const names = modules(file, source(BIN, file)).filter((name) => !name.startsWith('.'));
        return [file, [...new Set(names)].sort()];
    });
    assert.deepEqual(Object.fromEntries(used), USED_BY_BIN);

    const client = readdirSync(HERE).filter(
        (file) => file.endsWith('.mjs') && !file.endsWith('.test.mjs') && !file.endsWith('test-helpers.mjs'),
    );
    const online = [
        ...programs.filter((file) => usesNetwork(file, source(BIN, file))).map((file) => `bin/${file}`),
        ...client.filter((file) => usesNetwork(file, source(HERE, file))),
    ];
    assert.deepEqual(online, ['bin/model.mjs']);
    assert.ok(usesNetwork('tags.mjs', "import { get } from 'https';"));
});
