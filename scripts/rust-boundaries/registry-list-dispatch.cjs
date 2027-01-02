'use strict';

const path = require('node:path').posix;

function flag(file, code, pattern, remedy, fail) {
    const hit = pattern.exec(code);
    if (hit) fail(file, remedy + ' (found ' + hit[0].trim().slice(0, 80) + ')');
}

function names(entries, field) {
    return [...new Set(entries.map((entry) => entry[field]).filter(Boolean))].join('|');
}

function checkLiteralDispatch(file, code, key, variant, matchKey, selector, table, fix, fail) {
    flag(
        file,
        code,
        new RegExp('\\b(?:const|static)\\s+\\w*' + table + '\\w*\\s*:[^=]+=\\s*&?\\s*\\[[^;]*?' + key),
        fix,
        fail,
    );
    flag(
        file,
        code,
        new RegExp('\\(\\s*' + key + '\\s*,\\s*(?:' + variant + (matchKey ? '|(?:\\w+\\s*::\\s*)*run\\w*' : '') + ')'),
        fix,
        fail,
    );
    flag(
        file,
        code,
        new RegExp(
            '\\b' +
                selector +
                '(?:\\.as_str\\(\\))?\\s*(?:==|!=)\\s*' +
                key +
                '|' +
                key +
                '\\s*(?:==|!=)\\s*' +
                selector +
                '\\b',
        ),
        fix,
        fail,
    );
    flag(
        file,
        code,
        new RegExp(
            '\\bmatches!\\s*\\([^,]+,\\s*' +
                key +
                '|\\[\\s*' +
                key +
                '(?:\\s*,\\s*' +
                key +
                ')*\\s*,?\\s*\\]\\s*\\.contains\\b',
        ),
        fix,
        fail,
    );
}

function checkMatchDispatch(file, code, name, owner, matchKey, key, arm, fix, fail) {
    if (file === owner || arm.test(code)) {
        const subject = matchKey
            ? /\bmatch\b/
            : new RegExp('\\bmatch\\s+&?[\\w.]*\\b(?:\\w*' + name.slice(0, -1) + '\\w*|lang|provider|id|name|key)\\b');
        let outer = code;
        while (/\{[^{}]*\}/.test(outer)) {
            outer = outer.replace(/(?:\bmatch\s+[^;{}]+)?\{[^{}]*\}/g, (block) => {
                const hasArm = matchKey ? matchKey(block, new RegExp(key)) : arm.test(block);
                if (subject.test(block) && hasArm) fail(file, fix);
                if (file === owner && /Self\s*::\s*\$\w+\s*=>/.test(block) && /\b_\s*=>/.test(block))
                    fail(file, 'generate exhaustive ' + name + '! arms without a wildcard');
                return ' ';
            });
        }
    }
}

function checkListDispatch(file, code, name, list, fail, dispatch) {
    const { entries, file: owner } = list;
    if (!entries?.length) return;
    const { matchKey, operation } = dispatch;
    const variants = names(entries, 'variant');
    const modules = names(entries, 'module');
    const keys = entries.map((entry) => entry.key).filter(Boolean);
    const key = '"(?:' + keys.join('|') + ')"';
    const directoryFiles = list.definitionFiles?.length ? list.definitionFiles : [list.modFile];
    const directories = [...new Set(directoryFiles.map((definition) => path.dirname(definition)))];
    const fix = 'remove secondary ' + name + ' dispatch, use ' + operation + ' via ' + owner;
    const types = name === 'languages' && /\benum\s+Language\b/.test(code) ? 'TreeSitterLanguage' : dispatch.types;
    const prefixes = new RegExp('\\bimpl\\s+(?:' + types + ')\\b').test(code) ? types + '|Self' : types;
    const variant = '\\b(?:' + prefixes + ')\\s*::\\s*(?:' + variants + ')\\b';
    if (!matchKey || file === owner)
        flag(file, code, new RegExp(variant + '\\s*(?:=>|\\||if\\b)|\\b(?:if|while)\\s+let\\s+' + variant), fix, fail);
    flag(
        file,
        code,
        new RegExp('\\b' + name + '\\s*::\\s*(?:\\{[^;]*?\\b)?(?:' + modules + ')\\b'),
        'keep feature modules private, use ' + owner,
        fail,
    );
    if (directories.some((directory) => file.startsWith(directory + '/'))) {
        flag(
            file,
            code,
            new RegExp('\\bpub(?:\\s*\\([^)]*\\))?\\s+mod\\s+(?:\\$\\w+|(?:' + modules + ')\\b)'),
            'declare private modules in ' + owner,
            fail,
        );
        flag(
            file,
            code,
            new RegExp('\\bsuper\\s*::\\s*(?:\\{[^;]*?\\b)?(?:' + modules + ')\\b'),
            'avoid sibling feature imports, use ' + owner,
            fail,
        );
    }
    const selector = matchKey
        ? '\\w+'
        : name === 'languages'
          ? '(?:\\w*language\\w*|lang|id|name)'
          : '(?:\\w*' + name.slice(0, -1) + '\\w*|id|name|key)';
    const table = matchKey
        ? dispatch.table
        : name === 'languages'
          ? '(?:LANGUAGES?|PROVIDERS?)'
          : name.slice(0, -1).toUpperCase() + 'S?';
    checkLiteralDispatch(file, code, key, variant, matchKey, selector, table, fix, fail);
    const arm = new RegExp(key + '\\s*\\)?\\s*(?:\\||=>)');
    checkMatchDispatch(file, code, name, owner, matchKey, key, arm, fix, fail);
}

function checkFormatDispatch(file, code, list, fail, { prefix, tables }) {
    const { entries, file: owner, modFile, dir } = list;
    const flagFormat = (pattern, remedy) => flag(file, code, pattern, remedy, fail);
    if (file !== owner) flagFormat(/\bformats!\s*\{/, 'keep the only formats! list in ' + owner);
    const callbacks = tables.formatCallbacks;
    for (const [macroName, callback] of callbacks[file] ?? []) {
        const macroPath = macroName.replaceAll('::', '\\s*::\\s*');
        if (!new RegExp('\\b' + macroPath + '!\\s*\\(\\s*measured\\s+' + callback + '\\s*\\)').test(code))
            fail(file, 'derive measured fields with ' + macroName + '!(measured ' + callback + ')');
    }
    if (file === dir + '/load.rs') {
        const modules = names(entries, 'module');
        flagFormat(
            new RegExp(
                '\\b(?:formats|connectors|super|crate|' +
                    prefix.replaceAll('-', '_') +
                    'inputs)\\s*::\\s*(?:\\{[^;]*?\\b)?(?:api|' +
                    modules +
                    ')\\b',
            ),
            'load through Format in ' + owner + ', never through a parser API',
        );
    }
    if (file === modFile || file === 'facts/src/model/review.rs' || tables.measuredFiles.test(file)) {
        const fields = entries
            .map((entry) => entry.measured)
            .filter(Boolean)
            .join('|');
        if (fields)
            flagFormat(
                new RegExp('(?:\\.\\s*(?:' + fields + ')\\b|\\b(?:' + fields + ')\\s*:(?!:))'),
                'derive measured fields through MeasuredInputs from ' + owner,
            );
    }
}

module.exports = { checkFormatDispatch, checkListDispatch };
