'use strict';

const path = require('node:path').posix;
const { checkRegistryFolders } = require('./registry-folders.cjs');

function registry(listFile, modFile = listFile) {
    return { listFile, modFile };
}

const registries = {
    languages: { ...registry('types/src/languages/mod.rs'), callback: true },
    formats: { ...registry('facts/src/format_list.rs', 'inputs/src/formats/mod.rs'), wireNames: true },
    sources: registry('evidence/src/lib.rs'),
    steps: { ...registry('query/src/query/steps/mod.rs'), fileEntries: true, wireNames: true },
};

const formatSupport = new Set(['load.rs', 'registry.rs', 'validate.rs']);

function rows(name, body, config) {
    if (config.rows) return config.rows(body);
    if (name === 'sources')
        return body
            .split(',')
            .filter((row) => row.trim())
            .map((row) => {
                // Request fields in brackets follow the name of a source.
                const module = row
                    .trim()
                    .replace(/^r#/, '')
                    .replace(/\s*\(.*\)$/s, '');
                return { module, variant: module, key: module };
            });
    return body
        .split(',')
        .filter((row) => row.trim())
        .map((row) => {
            const [module, variant, field] = row.trim().split(/\s+/);
            return {
                module: module?.replace(/^r#/, ''),
                variant: variant?.split('(')[0],
                field: name === 'formats' ? field : undefined,
                key: config.wireNames ? /"([\w-]+)"/.exec(row)?.[1] : module?.replace(/^r#/, ''),
                measured: name === 'formats' && /\[\s*\w/.test(row) ? field : undefined,
                hook: name === 'formats' ? /\+\s*(\w+)/.exec(row)?.[1] : undefined,
            };
        });
}

function callbackBody(file, name, files, read, fail) {
    const source = typeof files.get(file) === 'string' ? read(file) : undefined;
    const macroName = 'with_' + name;
    const definitions = (source?.macros ?? []).filter((macro) => macro.name === macroName);
    if (definitions.length !== 1) {
        fail(
            file,
            'define one exported ' +
                macroName +
                '! macro and remove duplicate or missing ' +
                name.slice(0, -1) +
                ' lists',
        );
        return '';
    }
    const raw = files.get(file);
    const code = raw.slice(definitions[0].start, definitions[0].end);
    const parameters = [...code.matchAll(/\(\s*\$(\w+)\s*:\s*ident\s*\)\s*=>/g)];
    const expansions = [...code.matchAll(/\$(\w+)\s*!\s*\{([^{}]*)\}/g)];
    const rows = name.slice(0, -1);
    if (
        !new RegExp('#\\s*\\[\\s*macro_export\\s*\\]\\s*macro_rules!\\s*' + macroName + '\\b').test(raw) ||
        parameters.length !== 1 ||
        expansions.length !== 1 ||
        parameters[0][1] !== expansions[0][1]
    ) {
        fail(file, 'export one ' + macroName + '! callback arm that expands the shared ' + rows + ' rows');
        return '';
    }
    return expansions[0][2];
}

function checkLanguageDefinitions(file, files, read, fail, prefix) {
    const types = prefix.replaceAll('-', '_') + 'types';
    for (const [definition, callback, qualified] of [
        [file, 'languages', 'crate::with_languages!'],
        ['lang-syntax/src/languages/mod.rs', 'grammar_tables', types + '::with_languages!'],
    ]) {
        const parsed = typeof files.get(definition) === 'string' ? read(definition) : undefined;
        const code = parsed?.code ?? '';
        const calls = [
            ...code.matchAll(
                new RegExp(
                    '\\b(?:' + types + '\\s*::\\s*)?(?:crate\\s*::\\s*)?with_languages!\\s*\\(\\s*(\\w+)\\s*\\)',
                    'g',
                ),
            ),
        ];
        const expected = new RegExp(
            '\\b' + qualified.replace(/::/g, '\\s*::\\s*') + '\\s*\\(\\s*' + callback + '\\s*\\)',
        );
        if (calls.length !== 1 || calls[0][1] !== callback || !expected.test(code))
            fail(definition, 'invoke with_languages! through ' + qualified + '(' + callback + ')');
        if ((parsed?.macros ?? []).filter((macro) => macro.name === callback).length !== 1)
            fail(definition, 'define one local ' + callback + '! callback for with_languages! rows');
    }
}

function checkFormatContract(files, read, fail, modFile) {
    for (const [owner, children] of [
        [modFile, formatSupport],
        ['facts/src/connectors/mod.rs', ['checks.rs', 'model.rs', 'runtime.rs', 'istanbul_coverage.rs']],
        ['facts/src/diagram/mod.rs', ['links.rs']],
        ['facts/src/runtime/mod.rs', ['model.rs']],
        ['runtime/src/runtime/mod.rs', ['profile.rs']],
    ]) {
        const source = typeof files.get(owner) === 'string' ? read(owner).code : '';
        for (const child of children) {
            const moduleName = path.basename(child, '.rs');
            if (
                typeof files.get(path.join(path.dirname(owner), child)) !== 'string' ||
                !new RegExp('\\bpub\\s+mod\\s+' + moduleName + '\\s*;').test(source)
            )
                fail(owner, 'declare shared input contract pub mod ' + moduleName + '; and supply ' + child);
        }
    }
}

function validateEntries(name, file, entries, fail, config) {
    const fields = ['module', 'variant', 'key'];
    if (name === 'formats' || config.ranks) fields.push('field');
    if (config.ranks) fields.push(...config.ranks);
    for (const entry of entries) {
        const valid =
            /^\w+$/.test(entry.module ?? '') &&
            /^\w+$/.test(entry.variant ?? '') &&
            /^[\w-]+$/.test(entry.key ?? '') &&
            (name !== 'formats' || /^\w+$/.test(entry.field ?? '')) &&
            (!config.ranks ||
                (/^\w+$/.test(entry.field ?? '') && config.ranks.every((field) => /^\d+$/.test(entry[field] ?? ''))));
        if (!valid)
            fail(
                file,
                'supply a module, variant, ' +
                    (name === 'formats' || config.ranks ? 'field, ' : '') +
                    (config.ranks ? 'wire name and numeric check/wire ranks for each ' : 'and wire name for each ') +
                    name +
                    '! entry',
            );
    }
    for (const field of fields) {
        const seen = new Set();
        for (const entry of entries) {
            const value = entry[field];
            if (seen.has(value))
                fail(
                    file,
                    config.ranks?.includes(field)
                        ? 'use a unique ' + field + ' rank in ' + name + '! for ' + value
                        : 'use a unique ' + field + ' in ' + name + '! for ' + value,
                );
            seen.add(value);
        }
    }
}

function readRegistries(files, read, fail, { prefix, external, tables }) {
    const lists = {};
    for (const [name, config] of Object.entries(tables.registries)) {
        const { listFile: file, modFile } = config;
        const definitionFiles = config.definitionFiles ?? [modFile];
        const source = typeof files.get(file) === 'string' ? read(file) : undefined;
        const calls = config.callback
            ? (source?.macros ?? []).filter((macro) => macro.name === 'with_' + name)
            : [...(source?.code ?? '').matchAll(new RegExp('\\b' + name + '!\\s*\\{([^{}]*)\\}', 'g'))];
        const body = config.callback ? callbackBody(file, name, files, read, fail) : (calls[0]?.[1] ?? '');
        const entries = rows(name, body, config).filter((entry) => {
            const valid =
                /^\w+$/.test(entry.module ?? '') &&
                /^\w+$/.test(entry.variant ?? '') &&
                /^[\w-]+$/.test(entry.key ?? '');
            if (!valid) fail(file, 'supply a module, variant and wire name for each ' + name + '! entry');
            return valid;
        });
        if (calls.length !== 1 || !entries.length) {
            const listName = config.callback ? 'with_' + name + '! callback' : name + '! list';
            fail(file, 'provide exactly one nonempty ' + listName);
        }
        const imported = external.includes(file.split('/')[0]);
        if (!imported) {
            validateEntries(name, file, entries, fail, config);
            if (name === 'formats') checkFormatContract(files, read, fail, modFile);
            if (name === 'languages') checkLanguageDefinitions(file, files, read, fail, prefix);
            config.checkDefinitions?.(file, definitionFiles, files, read, fail);
            checkRegistryFolders({
                config,
                name,
                file,
                modFile,
                definitionFiles,
                entries,
                files,
                read,
                fail,
                formatSupport,
            });
        }
        lists[name] = { ...config, file, modFile, definitionFiles, entries, dir: path.dirname(modFile), imported };
    }
    return lists;
}

module.exports = { registry, registries, formatSupport, readRegistries };
