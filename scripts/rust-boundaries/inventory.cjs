'use strict';

const { TS7_FILE } = require('./source-shape.cjs');
const { parseLintAttribute } = require('./syntax.cjs');
const { createRustCounter } = require('../source-size/rust.cjs');
const { FILE_LIMIT, TS7_DATA_PATH, fileFinding } = require('../source-size/limits.cjs');

function repoPath(file, prefix) {
    return file.startsWith('crates/') ? file : 'crates/' + prefix + file;
}

async function measureRustFiles(sources, { prefix, parserWasm }) {
    const counter = await createRustCounter(parserWasm, repoPath(TS7_FILE, prefix));
    try {
        const measured = new Map();
        for (const [file, source] of sources) {
            if (typeof source !== 'string') continue;
            const path = repoPath(file, prefix);
            measured.set(path, counter.count(source, path));
        }
        return measured;
    } finally {
        counter.close();
    }
}

function rustFileFindings(files, prefix) {
    const findings = [];
    for (const [file, info] of files) {
        if (file === (prefix ? repoPath(TS7_FILE, prefix) : TS7_DATA_PATH) && info.dataOnly) continue;
        const finding = fileFinding(file, info.lines, 'rust');
        if (finding) findings.push(finding);
    }
    return findings;
}

function validateRetiredInventoryFields(inventory, fail) {
    if (Object.prototype.hasOwnProperty.call(inventory, 'longFunctions'))
        fail('scripts/rust-boundaries/inventory.json: remove retired longFunctions');
    for (const key of [
        'productionFileLines',
        'fileSlackLines',
        'oversizedFiles',
        'exceptionalFiles',
        'preexistingCycleEdges',
    ])
        if (Object.prototype.hasOwnProperty.call(inventory, key)) {
            const policy =
                key === 'preexistingCycleEdges'
                    ? 'detected module cycles are blocking'
                    : 'Rust file sizes use the shared scripts/source-size counter';
            fail('scripts/rust-boundaries/inventory.json: remove retired ' + key + '; ' + policy);
        }
}

function validateLintSuppressions(suppressions, fail) {
    for (const suppression of suppressions) {
        const calls = [];
        if (Array.isArray(suppression.lints)) calls.push({ lints: suppression.lints });
        if (typeof suppression.text === 'string') calls.push(...parseLintAttribute(suppression.text));
        if (
            calls.some((call) =>
                call.lints.some((lint) => lint === 'warnings' || /^clippy::(?:all|pedantic|restriction)$/.test(lint)),
            )
        )
            fail(suppression.path + ':' + suppression.line + ': remove blanket lint allowances and expectations');
        if (calls.some((call) => call.lints.includes('clippy::too_many_lines')))
            fail(
                suppression.path +
                    ':' +
                    suppression.line +
                    ': remove size-related lint suppression and split the responsibility or signature',
            );
    }
}

function validateInventory(inventory, _files, _functions, suppressions, fail, _families) {
    validateRetiredInventoryFields(inventory, fail);
    validateLintSuppressions(suppressions, fail);
}

function inventorySummary(files, functions, issues, prefix) {
    const rows = [...files]
        .map(([file, info]) => ({
            path: repoPath(file, prefix),
            codeLines: typeof info === 'number' ? info : info.lines,
        }))
        .sort((left, right) => left.path.localeCompare(right.path));
    const dataOnlyFiles = new Set(
        [...files]
            .filter(([file, info]) => repoPath(file, prefix) === repoPath(TS7_FILE, prefix) && info?.dataOnly)
            .map(([file]) => repoPath(file, prefix)),
    );
    return {
        files: rows,
        fileCounts: {
            production: rows.length,
            overLimit: rows.filter((row) => row.codeLines > FILE_LIMIT && !dataOnlyFiles.has(row.path)).length,
        },
        astFunctionCounts: {
            over120: functions.filter((fn) => fn.lines > 120).length,
            over150: functions.filter((fn) => fn.lines > 150).length,
            over200: functions.filter((fn) => fn.lines > 200).length,
        },
        astLongFunctionCandidates: functions
            .filter((fn) => fn.lines > 120)
            .map((fn) => ({ path: repoPath(fn.path, prefix), item: fn.item, astBodyLines: fn.lines }))
            .sort((left, right) => left.path.localeCompare(right.path) || left.item.localeCompare(right.item)),
        issues,
    };
}

module.exports = { validateInventory, inventorySummary, measureRustFiles, rustFileFindings, repoPath };
