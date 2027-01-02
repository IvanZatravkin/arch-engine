'use strict';

const path = require('node:path').posix;
const { macroModuleMembers, macroTokenSource } = require('./macro-items.cjs');
const { cleanName, pathParts } = require('./use-tree.cjs');
const { macroDefinitionFor } = require('./registry-macro-resolution.cjs');

function parseInvocation(text) {
    const head = /^\s*((?:(?:r#)?[A-Za-z_]\w*\s*::\s*)*(?:r#)?[A-Za-z_]\w*)\s*!\s*([\s\S]*)$/.exec(text);
    if (!head) return undefined;
    let body = head[2].trim().replace(/;\s*$/, '').trim();
    if ((body.startsWith('(') && body.endsWith(')')) || (body.startsWith('{') && body.endsWith('}')))
        body = body.slice(1, -1);
    const parts = pathParts(head[1]);
    if (!parts.length) return undefined;
    return { parts, macro: parts.at(-1), body, text };
}

function macroBody(state, file, name) {
    if (!file) return undefined;
    if (typeof state.files.get(file) !== 'string') return undefined;
    const matches = state.read(file).macros.filter((item) => cleanName(item.name) === cleanName(name));
    return matches.length === 1 ? state.files.get(file).slice(matches[0].start, matches[0].end) : undefined;
}

function languageRows(state, list) {
    const entries = list?.entries ?? [];
    const sourceBody = macroBody(state, list?.file, 'with_languages');
    const registered = sourceBody && /\$emit\s*!\s*\{([\s\S]*?)\}/.exec(sourceBody)?.[1];
    if (!registered) return entries;
    const prior = new Map(entries.map((entry) => [entry.module, entry]));
    return registered
        .split(',')
        .map((text) => {
            const row = /^(?:r#)?(\w+)\s+(\w+)(?:\(\s*(\w+)\s*\))?(?:\s*=>\s*(\w+))?$/.exec(text.trim());
            if (!row) return undefined;
            return {
                ...prior.get(row[1]),
                module: row[1],
                variant: row[2],
                table: row[3],
                dispatch: row[4],
            };
        })
        .filter(Boolean);
}

function inlineEntries(body) {
    return body
        .split(',')
        .map((row) => /^\s*(?:r#)?([A-Za-z_]\w*)\b/.exec(row))
        .filter(Boolean)
        .map((match) => ({ module: cleanName(match[1]) }));
}

function generatedChildren(state, registry, entries, line) {
    const expand = state.lists[registry]?.children;
    if (expand) return expand(state, entries, line);
    return entries.map((entry) => {
        const name = cleanName(entry.module);
        const child = { name, visibility: 'private', generated: true };
        if (registry === 'languages' && state.crate === 'lang-syntax')
            child.generatedFile = path.join(state.crate, 'src/languages', name, 'mod.rs');
        else child.generatedFile = entry.file;
        return child;
    });
}

function generatedEntry(state, mod, registry, macro, entries, invocation) {
    const template = macroDefinitionFor(state, mod, macro);
    const counts = new Map();
    for (const entry of entries) counts.set(cleanName(entry.module), (counts.get(cleanName(entry.module)) ?? 0) + 1);
    const declaresModules = Boolean(template && /\bmod\s+\$(?:module|name)\b/.test(macroTokenSource(template.body)));
    const unique =
        Boolean(template) &&
        entries.every(
            (entry) => /^\w+$/.test(cleanName(entry.module) ?? '') && counts.get(cleanName(entry.module)) === 1,
        );
    const mounted = unique ? entries : [];
    const children = declaresModules ? generatedChildren(state, registry, mounted, invocation.line) : [];
    return {
        macro,
        registry,
        entries: mounted,
        readMembers: state.lists[registry]?.readMembers,
        names: mounted.map((entry) => cleanName(entry.module)),
        declaresModules,
        children,
        call: invocation,
    };
}

function macroVisibility(body) {
    const declaration = /\b(pub(?:\s*\([^)]*\))?)\s+mod\s+\$(?:module|name)\b/.exec(macroTokenSource(body ?? ''));
    return declaration?.[1].replace(/\s+/g, '') ?? 'private';
}

function generatedFor(state, mod) {
    const registryCalls = [];
    let generated;
    for (const text of mod.itemMacroCalls ?? []) {
        const invocation = parseInvocation(text);
        if (!invocation) continue;
        const args = /^\s*(?:(?:r#)?[A-Za-z_]\w*\s*)+$/.test(invocation.body)
            ? (invocation.body.match(/(?:r#)?[A-Za-z_]\w*/g) ?? []).map(cleanName)
            : [];
        const offset = mod.code.indexOf(text);
        invocation.line = mod.line + (offset < 0 ? 0 : mod.code.slice(0, offset).split('\n').length - 1);
        let registry;
        let callback;
        let mode;
        if (invocation.macro.startsWith('with_') && state.lists[invocation.macro.slice(5)]?.callback) {
            registry = invocation.macro.slice(5);
            callback = args.length === 1 ? args[0] : undefined;
            mode = 'callback';
        } else if (invocation.macro === 'with_input_formats') {
            registry = 'formats';
            mode = args.length === 2 ? args[0] : undefined;
            callback = args.length === 2 ? args[1] : undefined;
        } else if (['steps', 'sources'].includes(invocation.macro) || state.lists[invocation.macro]?.listMacro) {
            registry = invocation.macro;
            callback = invocation.macro;
            mode = 'list';
        } else {
            continue;
        }
        if (invocation.macro.startsWith('with_')) {
            const shared = {
                parts: invocation.parts,
                registry,
                callback,
                mode,
                line: invocation.line,
                text: invocation.text,
            };
            registryCalls.push({ ...shared, role: 'registry' });
            if (callback) registryCalls.push({ ...shared, parts: [callback], role: 'callback' });
        } else if (mode === 'list')
            registryCalls.push({
                parts: invocation.parts,
                registry,
                callback,
                mode,
                line: invocation.line,
                text: invocation.text,
                role: 'template',
            });
        if (mode === 'packing') continue;
        if (registry === 'formats' && mode !== 'registry') continue;
        if (mode === 'list' && state.lists[registry] && mod.file !== state.lists[registry].file) continue;
        if (registry === 'formats' && mod.file === state.lists.formats?.file) continue;
        const entries =
            registry === 'languages'
                ? languageRows(state, state.lists.languages)
                : state.lists[registry]
                  ? (state.lists[registry].entries ?? [])
                  : mode === 'list'
                    ? inlineEntries(invocation.body)
                    : [];
        let next;
        const previousLine = mod.macroResolutionLine;
        mod.macroResolutionLine = invocation.line;
        try {
            if (registry === 'languages' && callback === 'grammar_tables') {
                const tables = entries.filter((entry) => entry.table);
                next = generatedEntry(state, mod, registry, callback, tables, invocation);
            } else {
                next = generatedEntry(state, mod, registry, callback, entries, invocation);
            }
        } finally {
            if (previousLine === undefined) delete mod.macroResolutionLine;
            else mod.macroResolutionLine = previousLine;
        }
        generated = generated ? { ...generated, entries: [], names: [], children: [], ambiguous: true } : next;
    }
    return { generated, registryCalls };
}

function hookExports(template, hook) {
    const escaped = hook.replace(/[.*+?^(){}|[\]\\$]/g, '\\$&');
    const arm = new RegExp('\\(@hook\\s+' + escaped + '\\s+\\$module:ident\\)\\s*=>\\s*\\{([^{}]*)\\}').exec(
        template,
    )?.[1];
    if (!arm) return [];
    return [...arm.matchAll(/\b(pub(?:\s*\([^)]*\))?\s+use)\s+\$module::(?:r#)?([A-Za-z_]\w*)\s*;/g)].map((match) => ({
        name: match[2],
        visibility: match[1].startsWith('pub(') ? match[1].slice(0, match[1].indexOf('use')).trim() : 'pub',
    }));
}

function generatedReference(mod, moduleName, member) {
    return {
        parts: [moduleName, ...member],
        file: mod.file,
        line: mod.generated.call?.line ?? mod.line,
        text: moduleName + '::' + member.join('::'),
        kind: 'macro-expanded',
    };
}

function addRegistryReads(mod) {
    const generated = mod.generated;
    const template = mod.template?.body;
    if (
        !generated ||
        !template ||
        (!generated.readMembers && !['languages', 'steps', 'formats'].includes(generated.registry))
    )
        return;
    mod.generatedRefs ??= [];
    if (generated.registry === 'formats') {
        mod.generatedBindings = [];
        for (const entry of generated.entries) {
            if (!entry.hook) continue;
            for (const exported of hookExports(template, entry.hook)) {
                mod.generatedBindings.push({
                    name: exported.name,
                    parts: [entry.module, exported.name],
                    visibility: exported.visibility,
                    line: mod.line,
                });
                mod.generatedRefs.push(generatedReference(mod, entry.module, [exported.name]));
            }
        }
        return;
    }
    const members = macroModuleMembers(template);
    for (const entry of generated.entries) {
        const reads = [...members];
        if (generated.registry === 'languages' && generated.macro === 'languages' && entry.dispatch)
            reads.push([entry.dispatch]);
        if (generated.registry === 'languages' && generated.macro === 'grammar_tables' && entry.table)
            reads.push([entry.table]);
        for (const member of reads) mod.generatedRefs.push(generatedReference(mod, entry.module, member));
    }
}

function finishRegistryExpansions(state) {
    for (const mod of state.result) {
        if (mod.generated) {
            mod.template = macroDefinitionFor(state, mod, mod.generated.macro);
            if (mod.generated.declaresModules) {
                const visibility = macroVisibility(mod.template?.body);
                const names = new Set(mod.generated.names);
                for (const child of mod.children.values())
                    if (names.has(child.name)) child.mountVisibility = visibility;
            }
        }
        addRegistryReads(mod);
        for (const rule of state.rules) rule.expand?.(mod, state);
    }
}
module.exports = { finishRegistryExpansions, generatedFor, macroDefinitionFor, macroVisibility };
