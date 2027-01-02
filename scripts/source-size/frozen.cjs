'use strict';

// Files that a program leaves out of its size check: exact paths, sorted.
function validateFrozenPaths(paths) {
    if (!Array.isArray(paths)) throw new Error('frozen paths must be an array');
    const seen = new Set();
    let prior = '';
    for (const item of paths) {
        if (
            typeof item !== 'string' ||
            !item ||
            item.startsWith('/') ||
            item.includes('\\') ||
            item.split('/').some((part) => !part || part === '.' || part === '..') ||
            /[?*{}[\]]/.test(item)
        ) {
            throw new Error('invalid frozen source path: ' + JSON.stringify(item));
        }
        if (seen.has(item)) throw new Error('duplicate frozen source path: ' + item);
        if (prior && item.localeCompare(prior) < 0) throw new Error('frozen source paths must be sorted');
        seen.add(item);
        prior = item;
    }
    return seen;
}

module.exports = { validateFrozenPaths };
