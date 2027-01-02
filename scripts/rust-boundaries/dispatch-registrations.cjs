'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { production, walkRustSrc } = require('./source.cjs');
const { formatSupport } = require('./registries.cjs');

function languageRows(source, file, report) {
    const definitions = [...source.matchAll(/\bmacro_rules!\s+with_languages\b/g)];
    const emissions = [
        ...source.matchAll(
            /\bmacro_rules!\s+with_languages\s*\{\s*\(\s*\$emit\s*:\s*ident\s*\)\s*=>\s*\{\s*\$emit\s*!\s*\{([^{}]*)\}\s*\}\s*;\s*\}/g,
        ),
    ];
    const calls = [...source.matchAll(/\$emit\s*!\s*\{/g)];
    const rows = (emissions[0]?.[1] ?? '')
        .split(',')
        .map((row) => row.trim())
        .filter(Boolean);
    if (
        definitions.length !== 1 ||
        emissions.length !== 1 ||
        calls.length !== 1 ||
        !rows.length ||
        !/#\s*\[\s*macro_export\s*\]\s*macro_rules!\s*with_languages\b/.test(source)
    )
        report(file, 'provide one nonempty with_languages! callback');
    return rows.flatMap((row) => {
        const fields = /^(?:r#)?(\w+)\s+((?:r#)?\w+)(?:\(\s*(\w+)\s*\))?(?:\s*=>\s*(\w+))?$/.exec(row);
        if (!fields) {
            report(file, 'use module, variant, optional table, and optional dispatch in with_languages!');
            return [];
        }
        const module = fields[1].replace(/^r#/, '');
        return [
            { row, module, variant: fields[2].replace(/^r#/, ''), table: fields[3], dispatch: fields[4], key: module },
        ];
    });
}

function macroModules(root, { prefix, tables }) {
    const files = Object.values(tables.registries).flatMap(
        ({ modFile, definitionFiles }) => definitionFiles ?? [modFile],
    );
    return [...new Set(files.flatMap((file) => walkRustSrc(path.dirname(path.join(root, 'crates', prefix + file)))))];
}

function extractRegistrationKeys(name, file, id, code, keys, report) {
    const definitions =
        name === 'sources'
            ? /\bFamily\s*\{[^{}]*\}/g
            : /\bconst\s+\w*KINDS\s*:[^=]+=\s*&?\[[^\]]*\]|\b\w+_kinds!\s*\{[^}]*\}/g;
    const keyPattern = name === 'sources' ? /\b(provider|kind)\s*:\s*"([\w-]+)"(?=\s*[,}])/g : /"([\w-]+)"/g;
    let found = 0;
    let incomplete = false;
    for (const [definition] of code.matchAll(definitions)) {
        const matches = [...definition.matchAll(keyPattern)];
        if (name === 'sources' && new Set(matches.map((match) => match[1])).size !== 2) incomplete = true;
        for (const match of matches) {
            const key = match.at(-1);
            found++;
            if (keys.has(key) && keys.get(key) !== id) report(file, 'register ' + key + ' under only one module');
            keys.set(key, id);
        }
    }
    if (!found || incomplete) {
        const how =
            name === 'sources' ? 'literal strings in every Family { provider, kind }' : 'const *KINDS or *_kinds!';
        report(file, 'declare statically discoverable keys for ' + id + ' with ' + how + ' at ' + id + '/mod.rs');
    }
}

function registeredModuleFile(config, definitionFile, module) {
    const dir = path.posix.dirname(definitionFile);
    if (config.fileEntries) return path.posix.join(dir, module + '.rs');
    if (config.entry) return config.entry(dir, module, definitionFile === config.modFile);
    return path.posix.join(dir, module, 'mod.rs');
}

function validateRegistrationRows(name, config, rows, file, dir, keys, fields, modules, variants, report) {
    const ranks = Object.fromEntries((config.ranks ?? []).map((field) => [field, new Set()]));
    const unique = (set, key) => {
        if (!key || set.has(key)) report(file, 'remove duplicate or empty registration for ' + key);
        set.add(key);
    };
    for (const registration of rows) {
        const { module, variant, field } = registration;
        const id = (module ?? '').replace(/^r#/, '');
        if (!/^\w+$/.test(id)) {
            report(file, 'use a module identifier in ' + name + '!');
            continue;
        }
        unique(modules, id);
        if (name !== 'sources') {
            if (variant && /^\w+$/.test(variant)) unique(variants, variant);
            else report(file, 'supply a variant identifier for ' + id);
            const key = registration.key;
            if (!key || keys.has(key)) report(file, 'use a unique nonempty wire name for ' + id);
            else keys.set(key, id);
        }
        if (name === 'sources' || name === 'formats') {
            const owner = path.join(dir, id, 'mod.rs');
            if (fs.existsSync(owner))
                extractRegistrationKeys(name, file, id, production(fs.readFileSync(owner, 'utf8')), keys, report);
        }
        if (config.ranks || name === 'formats') {
            if (!field || fields.has(field)) report(file, 'remove duplicate or empty registration for ' + field);
            fields.set(field, id);
        }
        if (config.ranks) {
            for (const kind of config.ranks) {
                const rank = Number(registration[kind]);
                if (!Number.isSafeInteger(rank) || rank < 0 || rank >= rows.length || ranks[kind].has(rank))
                    report(file, 'use unique in-range ' + kind.toUpperCase() + ' ranks in with_' + name + '!');
                ranks[kind].add(rank);
            }
        }
    }
}

function checkDefinitionFiles(name, config, definitionFiles, resolve, modules, file, report) {
    if (config.checkFiles) return config.checkFiles(definitionFiles, resolve, modules, file, report);
    for (const definitionFile of definitionFiles) {
        const definitionDir = path.dirname(resolve(definitionFile));
        const fileEntries = config.fileEntries;
        const expected = new Set([...modules].map((module) => (fileEntries ? module + '.rs' : module)));
        if (name === 'formats') for (const child of formatSupport) expected.add(child);
        for (const child of fs.existsSync(definitionDir)
            ? fs.readdirSync(definitionDir, { withFileTypes: true })
            : []) {
            if (child.name === path.basename(definitionFile)) continue;
            if (!child.isDirectory() && !child.name.endsWith('.rs')) continue;
            if (config.allowChildren && child.isDirectory() && modules.has(child.name)) {
                const directFile = path.join(definitionDir, child.name + '.rs');
                const nestedEntry = path.join(definitionDir, child.name, 'mod.rs');
                if (!fs.existsSync(directFile))
                    report(file, 'keep registered command module ' + child.name + '.rs beside its child directory');
                if (fs.existsSync(nestedEntry))
                    report(
                        file,
                        'remove alternative command module ' + child.name + '/mod.rs; keep ' + child.name + '.rs',
                    );
                continue;
            }
            if (
                name === 'formats' &&
                child.isDirectory() &&
                formatSupport.has(child.name + '.rs') &&
                !modules.has(child.name) &&
                fs.existsSync(path.join(definitionDir, child.name + '.rs'))
            )
                continue;
            const valid =
                fileEntries || (name === 'formats' && formatSupport.has(child.name))
                    ? child.isFile()
                    : child.isDirectory() && fs.existsSync(path.join(definitionDir, child.name, 'mod.rs'));
            if (!valid || !expected.delete(child.name))
                report(
                    file,
                    'register ' +
                        child.name +
                        ' once in ' +
                        name +
                        '! and use ' +
                        (fileEntries ? '<name>.rs' : '<name>/mod.rs'),
                );
        }
        for (const missing of expected) report(file, 'supply the registered module ' + missing);
    }
}

function registrations(name, config, report, resolve) {
    const { listFile: file, modFile } = config;
    const definitionFiles = config.definitionFiles ?? [modFile];
    const dir = path.dirname(resolve(modFile));
    const listPath = resolve(file);
    const source = fs.existsSync(listPath) ? production(fs.readFileSync(listPath, 'utf8')) : '';
    let rows;
    if (name === 'languages') rows = languageRows(source, file, report);
    else if (config.sourceRows) rows = config.sourceRows(source, file, report);
    else {
        const calls = [...source.matchAll(new RegExp('\\b' + name + '!\\s*\\{([^}]*)\\}', 'g'))];
        const found = (calls[0]?.[1] ?? '')
            .split(',')
            .map((row) => row.trim())
            .filter(Boolean);
        if (calls.length !== 1 || !found.length) report(file, 'provide one nonempty ' + name + '! list');
        rows = found.map((row) => {
            // Request fields in brackets follow the name of a source.
            const names = name === 'sources' ? row.replace(/\s*\(.*\)$/s, '') : row;
            const [module, variant, field] = names.split(/\s+/);
            return { row, module, variant, field, key: /"([\w-]+)"/.exec(row)?.[1] };
        });
    }
    const modules = new Set();
    const keys = new Map();
    const fields = new Map();
    const variants = new Set();
    validateRegistrationRows(name, config, rows, file, dir, keys, fields, modules, variants, report);
    checkDefinitionFiles(name, config, definitionFiles, resolve, modules, file, report);
    const entries = [...modules].map((module) => ({
        module,
        file: registeredModuleFile(config, modFile, module),
        definitionFiles: definitionFiles.map((definition) => registeredModuleFile(config, definition, module)),
    }));
    return { name, file, modFile, definitionFiles, modules, keys, fields, variants, entries };
}

function readSourceRegistrations(report, resolve, registries) {
    return Object.entries(registries).map(([name, config]) => registrations(name, config, report, resolve));
}

module.exports = { extractRegistrationKeys, macroModules, readSourceRegistrations };
