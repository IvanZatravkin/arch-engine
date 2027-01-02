'use strict';
const { checkFormatDispatch, checkListDispatch } = require('./registry-list-dispatch.cjs');

function checkDispatch(file, code, lists, fail, settings) {
    for (const [name, dispatch] of Object.entries(settings.tables.listDispatch))
        checkListDispatch(file, code, name, lists[name], fail, dispatch);
    checkFormatDispatch(file, code, lists.formats, fail, settings);
    for (const rule of settings.rules) rule.dispatch?.(file, code, lists, fail);
}

module.exports = { checkDispatch };
