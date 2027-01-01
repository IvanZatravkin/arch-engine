// Jest's CommonJS runtime cannot evaluate import.meta.resolve. Load each resolved
// TS7 entry with Node so the compiler and its synchronous I/O share one realm.
module.exports = {
  process() {
    return { code: 'module.exports = process.getBuiltinModule("node:module").createRequire(__filename)(__filename);' };
  },
};
