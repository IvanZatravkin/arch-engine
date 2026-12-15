"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createRustArchitectureQuery = exports.rustArchitectureFactsKey = exports.collectRustArchitectureFacts = void 0;
/** Purpose: Expose the Rust architecture fact query through the Rust provider entry. */
const querying_1 = require("../../querying");
const facts_1 = require("./facts");
var facts_2 = require("./facts");
Object.defineProperty(exports, "collectRustArchitectureFacts", { enumerable: true, get: function () { return facts_2.collectRustArchitectureFacts; } });
exports.rustArchitectureFactsKey = (0, querying_1.defineFactKey)("rust-architecture");
const createRustArchitectureQuery = (parser, options = {}) => ({
    cacheKey: JSON.stringify(["rust-architecture-u6-v2", options.rawProdLineCount === true, options.attributeAnchoredSpans === true]),
    collect: (context) => (0, facts_1.collectRustArchitectureFacts)(parser, context, options),
    key: exports.rustArchitectureFactsKey,
});
exports.createRustArchitectureQuery = createRustArchitectureQuery;
