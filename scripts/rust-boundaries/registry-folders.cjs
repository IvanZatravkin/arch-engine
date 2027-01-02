'use strict';

const path = require('node:path').posix;

function hasRustDescendant(directory, files) {
    const prefix = directory + '/';
    for (const [file, source] of files)
        if (file.startsWith(prefix) && file.endsWith('.rs') && typeof source === 'string') return true;
    return false;
}

function supportModule(base, support) {
    return [...support].some((name) => path.basename(name, '.rs') === base);
}

function assignEntryFiles(entries, config, roots, expectedFile) {
    for (const entry of entries) {
        if (config.entry) {
            entry.definitionFiles = roots.map((definition, index) =>
                config.entry(path.dirname(definition), entry.module, index === 0),
            );
            entry.file = entry.definitionFiles[0];
        } else entry.file = expectedFile(entry.module);
    }
}

function checkRegistryFolders({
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
}) {
    const roots = definitionFiles?.length ? definitionFiles : [modFile];
    for (const owner of roots) {
        const dir = path.dirname(owner);
        const modules = new Set(entries.map((entry) => entry.module));
        const support = name === 'formats' && owner === modFile ? formatSupport : new Set();
        const expectedFile = (module) =>
            config.fileEntries ? path.join(dir, module + '.rs') : path.join(dir, module, 'mod.rs');
        const model = owner === roots[0];
        config.checkMount?.(owner, files, read, model, modules, fail);
        assignEntryFiles(entries, config, roots, expectedFile);
        for (const [child, source] of files) {
            if (path.dirname(child) !== dir || child === owner) continue;
            const base = path.basename(child);
            if (source === null) {
                if (modules.has(base)) {
                    const entry = entries.find((candidate) => candidate.module === base);
                    const directFile = path.join(dir, base + '.rs');
                    const nestedEntry = path.join(dir, base, 'mod.rs');
                    if (config.entry) {
                        const substitute = config.entry(dir, base, !model);
                        if (typeof files.get(directFile) === 'string')
                            fail(
                                directFile,
                                'remove the alternative module entry; keep ' +
                                    (entry?.definitionFiles[roots.indexOf(owner)] ?? nestedEntry),
                            );
                        if (typeof files.get(substitute) === 'string')
                            fail(
                                substitute,
                                'remove the alternative registry entry; keep ' +
                                    (entry?.definitionFiles[roots.indexOf(owner)] ?? nestedEntry),
                            );
                    } else if (config.fileEntries) {
                        if (typeof files.get(directFile) !== 'string')
                            fail(child, 'keep the registered ' + base + '.rs entry beside its child directory');
                        if (typeof files.get(nestedEntry) === 'string')
                            fail(child, 'remove the alternative ' + base + '/mod.rs entry; keep ' + base + '.rs');
                    } else {
                        if (typeof files.get(nestedEntry) !== 'string')
                            fail(child, 'supply registered module ' + nestedEntry + ' and mount it from ' + owner);
                        if (typeof files.get(directFile) === 'string')
                            fail(directFile, 'remove the alternative module entry; keep ' + nestedEntry);
                    }
                    if (entry && !config.entry) entry.file = expectedFile(base);
                } else if (supportModule(base, support)) {
                    const supportFile = [...support].find((name) => path.basename(name, '.rs') === base);
                    const directFile = path.join(dir, supportFile);
                    const nestedEntry = path.join(dir, base, 'mod.rs');
                    if (typeof files.get(directFile) !== 'string')
                        fail(child, 'keep ' + directFile + ' beside its declared child directory');
                    if (typeof files.get(nestedEntry) === 'string')
                        fail(child, 'remove the alternative ' + base + '/mod.rs; keep ' + directFile);
                } else {
                    fail(child, 'remove this free registry directory or register it once in ' + file);
                }
                if (!hasRustDescendant(child, files))
                    fail(child, 'remove this free directory or add and mount a Rust module beneath it');
                continue;
            }
            if (!child.endsWith('.rs')) continue;
            if (base === path.basename(owner) || support.has(base)) continue;
            const module = base.replace(/\.rs$/, '');
            if (modules.has(module) && !config.fileEntries) {
                const entry = entries.find((candidate) => candidate.module === module);
                const target = config.entry
                    ? entry?.definitionFiles[roots.indexOf(owner)]
                    : path.join(dir, module) + '/mod.rs';
                fail(child, 'remove the alternative module entry; mount ' + target);
            } else if (!modules.has(module) || !config.fileEntries)
                fail(
                    child,
                    'register the module once in ' +
                        file +
                        ' using ' +
                        (config.fileEntries ? '<name>.rs' : '<name>/mod.rs'),
                );
        }
        for (const entry of entries) {
            const expected = config.entry ? entry.definitionFiles[roots.indexOf(owner)] : expectedFile(entry.module);
            if (typeof files.get(expected) !== 'string')
                fail(owner, 'supply ' + expected + ' and mount it through the registry');
        }
        for (const supportFile of support) {
            const expected = path.join(dir, supportFile);
            if (typeof files.get(expected) !== 'string')
                fail(owner, 'supply shared input contract ' + supportFile + ' through ' + file);
        }
    }
}

module.exports = { checkRegistryFolders };
