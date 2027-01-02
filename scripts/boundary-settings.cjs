'use strict';

const { engineSettings } = require('./rust-boundaries/engine.cjs');

function settings() {
    return engineSettings({
        prefix: 'arch-engine-',
        parserWasm: require.resolve('./rust-grammar/tree-sitter-rust.wasm'),
    });
}

module.exports = { settings };
