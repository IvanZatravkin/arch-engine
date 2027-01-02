'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { findSiblingImport, production, qualifySelf, walkRustSrc } = require('./source.cjs');
const { extractRegistrationKeys, macroModules, readSourceRegistrations } = require('./dispatch-registrations.cjs');

// Query input is read through GitState; only the query host's git.rs runs Git on a commit.
function flagGitReads(file, flag, settings) {
    for (const crate of settings.tables.queryCrates) {
        const reads = file.startsWith(crate + '/src/commands/query') || file.startsWith(crate + '/src/query/host');
        if (reads && file !== crate + '/src/query/host/git.rs')
            flag(
                /\b(?:read_review_git|read_review_directory|run_readonly_git)\b/,
                'read query input through GitState (' +
                    settings.prefix +
                    'capture git/state.rs); only host/src/query/host/git.rs runs Git on a commit',
            );
    }
}

// Each query crate loads manifests in one file and opens evidence engines in one file.
function flagQueryOpens(file, flag, settings) {
    for (const crate of settings.tables.queryCrates) {
        if (!file.startsWith(crate + '/src/')) continue;
        if (file !== crate + '/src/inputs.rs') flag(/\bload_inputs_from_manifest\b/, settings.tables.manifestMessage);
        if (file !== crate + '/src/query.rs')
            flag(
                new RegExp(
                    '\\b(?:(?:' +
                        settings.prefix.replaceAll('-', '_') +
                        ')?evidence::(?:\\{[^;]*?\\b)?engine|Engine::new)\\b',
                ),
                'open evidence engines only via query.rs open_engine',
            );
    }
}

function checkSource(file, source, lists, report, settings) {
    const {
        tables: { dispatch },
        rules,
    } = settings;
    const code = qualifySelf(source);
    const flag = (pattern, fix) => {
        const hit = pattern.exec(code);
        if (hit) report(file, fix + ' (found ' + hit[0].trim().slice(0, 80) + ')');
    };
    flag(
        /#\s*\[\s*(?:path\s*=|cfg_attr\s*\([^\]]*\bpath\s*=)/,
        'avoid #[path = ...] module bypasses; place the module at its declared path',
    );
    flagGitReads(file, flag, settings);
    flagQueryOpens(file, flag, settings);
    for (const rule of rules) rule.source?.(file, flag);
    const arms = [];
    for (const { name, file: list, modFile = list, definitionFiles, modules, keys, fields, variants } of lists) {
        const group = [...modules].join('|');
        if (!group || !dispatch[name]) continue;
        const [paths, types, api] = dispatch[name];
        const scope = name === 'sources' ? settings.prefix.replaceAll('-', '_') + 'evidence' : name;
        const feature = '(?:r#)?(?:' + group + ')\\b';
        flag(
            new RegExp('\\b' + scope + '\\s*::\\s*(?:\\{[^;]*?\\b)?' + feature + '\\s*(?:::|[;,}]|as\\b)'),
            'private ' + name + ' import, use ' + api + ' via ' + list,
        );
        const roots = definitionFiles?.length ? definitionFiles : [modFile];
        const dirs = roots.map((rootFile) => rootFile.slice(0, rootFile.lastIndexOf('/') + 1));
        const dir = dirs.find((candidate) => file.startsWith(candidate));
        if (dir) {
            flag(
                new RegExp('\\bpub(?:\\([^)]*\\))?\\s+mod\\s+' + feature),
                'keep registered feature modules private in ' + list,
            );
            const sibling = findSiblingImport(code, modules, file, dir, name === 'formats' || name === 'sources');
            if (sibling)
                report(file, 'sibling feature import, use ' + api + ' via ' + list + ' (found ' + sibling + ')');
        }
        const ownerCrates = new Set([list.split('/')[0], ...roots.map((rootFile) => rootFile.split('/')[0])]);
        if ([...ownerCrates].some((crate) => file.startsWith(crate + '/')))
            flag(
                new RegExp('\\bpub(?:\\s*\\([^)]*\\))?\\s+mod\\s+\\$(?:\\w+)\\b'),
                'declare feature modules privately in ' + list,
            );
        if (variants.size) {
            const prefix = '(?:' + types + ')\\s*::\\s*';
            const variant = '(?:' + [...variants].join('|') + ')\\b';
            flag(
                new RegExp('\\b' + prefix + variant + '\\s*(?:\\([^{};]*?\\))?\\s*=>'),
                'manual ' + name + ' variant dispatch, use ' + api + ' via ' + list,
            );
            arms.push(prefix + '(?:' + variant + '|\\$\\w+)');
            if (new RegExp('macro_rules!\\s*(?:register_)?' + name + '\\b').test(code)) arms.push('Self::\\$\\w+');
        }
        if (!keys.size) continue;
        const foreign = ([, id]) =>
            !dirs.some((candidate) => file.startsWith(candidate + id + '/') || file === candidate + id + '.rs');
        const names = [...keys].filter(foreign);
        if (!names.length) continue;
        const key = '"(?:' + names.map(([registered]) => registered).join('|') + ')"';
        for (const rule of rules) rule.reads?.({ name, file, fields, foreign, key, flag, list });
        if (paths.test(file))
            flag(
                new RegExp(key + '\\s*(?:=>|\\|\\s*"|==|!=)|(?:==|!=)\\s*' + key + '|matches!\\([^,]+,\\s*' + key),
                'manual ' + name + ' name dispatch, use ' + api + ' via ' + list,
            );
    }
    const catchAll =
        /(?:^|[{,;\s]|\)\s*[*+?])(?!(?:true|false|if|else|match|in|as|where)\b)(?:_|[a-z_][a-z0-9_]*)(?:\s+if\b[^{},;]*)?\s*=>/;
    if (arms.length && catchAll.test(code)) {
        const arm = new RegExp('\\b(?:' + arms.join('|') + ')\\s*(?:\\([^;]*?\\))?\\s*=>');
        let outer = code;
        while (/\{[^{}]*\}/.test(outer))
            outer = outer.replace(/\{[^{}]*\}/g, (block) => {
                const hit = arm.test(block) && catchAll.exec(block);
                if (hit)
                    report(
                        file,
                        'wildcard or named catch-all in registered dispatch, generate one arm per variant from the list (found ' +
                            hit[0].replace(/^[{,;\s]+/, '').trim() +
                            ')',
                    );
                return ' ';
            });
    }
}

function checkRegistrations(report, root, settings, packages = []) {
    const dirs = new Map(packages.map((pkg) => [pkg.crate, pkg.dir]));
    function resolve(file) {
        const [crate, ...parts] = file.split('/');
        return path.join(dirs.get(crate) ?? path.join(root, 'crates', settings.prefix + crate), ...parts);
    }
    const lists = readSourceRegistrations(report, resolve, settings.tables.registries);
    for (const crate of settings.crates) {
        const src = resolve(crate + '/src');
        if (!fs.existsSync(src)) report(crate + '/src', 'missing crate source directory');
        for (const absolute of walkRustSrc(src)) {
            const relative = crate + '/src/' + path.relative(src, absolute).split(path.sep).join('/');
            if (/(?:^|\/)tests?\.rs|_tests\.rs$/.test(relative)) continue;
            checkSource(relative, production(fs.readFileSync(absolute, 'utf8')), lists, report, settings);
        }
    }
    return lists;
}

function moduleDescendant(mod, ancestor) {
    for (let current = mod; current; current = current.parent) if (current === ancestor) return true;
    return false;
}

function resolvedModule(resolution) {
    return resolution?.kind === 'module' || resolution?.kind === 'item' ? resolution.module : undefined;
}

function checkResolvedDispatch(modules, lists, fail, { tables: { remedies }, rules }) {
    for (const [name, list] of Object.entries(lists)) {
        for (const entry of list.entries ?? []) {
            const targetFiles = entry.definitionFiles?.length
                ? entry.definitionFiles
                : list.definitionFiles?.length > 1
                  ? list.definitionFiles.map((definitionFile) => {
                        const dir = definitionFile.slice(0, definitionFile.lastIndexOf('/') + 1);
                        return dir + (name === 'steps' ? entry.module + '.rs' : entry.module + '/mod.rs');
                    })
                  : [entry.file];
            const roots = [...new Set(targetFiles)].flatMap((file) => modules.filter((mod) => mod.file === file));
            const owners = new Set([list.file, list.modFile, ...(list.definitionFiles ?? [])]);
            for (const target of roots) {
                for (const mod of modules) {
                    if (mod.root !== target.root || moduleDescendant(mod, target) || owners.has(mod.file)) continue;
                    for (const ref of mod.refs ?? []) {
                        const definition = resolvedModule(ref.resolution);
                        if (!definition || !moduleDescendant(definition, target)) continue;
                        if (rules.some((rule) => rule.publicEntry?.(name, entry, target, mod, ref))) continue;
                        fail(
                            mod.file,
                            ref.line +
                                ': direct access to registered module ' +
                                entry.module +
                                ' resolves to ' +
                                definition.qualified.join('::') +
                                '; ' +
                                (remedies[name] ?? 'use the registered entry'),
                        );
                    }
                }
            }
        }
    }
}

module.exports = {
    checkRegistrations,
    checkResolvedDispatch,
    checkSource,
    extractRegistrationKeys,
    macroModules,
    production,
    readSourceRegistrations,
};
