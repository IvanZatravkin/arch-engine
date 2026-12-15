"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.loadTomlParser = void 0;
/** Purpose: Load the optional toml-eslint-parser package across CJS and ESM runtimes. */
const node_module_1 = require("node:module");
const tomlRequire = (0, node_module_1.createRequire)(__filename);
const loadTomlParser = () => {
    try {
        return tomlRequire("toml-eslint-parser");
    }
    catch (error) {
        const code = error.code;
        if (code === "MODULE_NOT_FOUND" ||
            code === "ERR_REQUIRE_ESM" ||
            code === "ERR_REQUIRE_ASYNC_MODULE" ||
            (error.name === "SyntaxError" && error.message.includes("Cannot use import statement outside a module"))) {
            return undefined;
        }
        throw error;
    }
};
exports.loadTomlParser = loadTomlParser;
