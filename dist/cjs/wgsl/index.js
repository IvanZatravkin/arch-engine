"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.normaliseWgsl = exports.wgsl = exports.createWeslResolver = exports.wgslFactsKey = exports.createWgslFactsQuery = exports.createWgslParser = exports.createNagaOnlyWgslParser = void 0;
/** Purpose: Public contracts for the captured-source WGSL provider. */
var bridge_1 = require("./bridge");
Object.defineProperty(exports, "createNagaOnlyWgslParser", { enumerable: true, get: function () { return bridge_1.createNagaOnlyWgslParser; } });
Object.defineProperty(exports, "createWgslParser", { enumerable: true, get: function () { return bridge_1.createWgslParser; } });
var facts_1 = require("./facts");
Object.defineProperty(exports, "createWgslFactsQuery", { enumerable: true, get: function () { return facts_1.createWgslFactsQuery; } });
Object.defineProperty(exports, "wgslFactsKey", { enumerable: true, get: function () { return facts_1.wgslFactsKey; } });
var wesl_1 = require("./wesl");
Object.defineProperty(exports, "createWeslResolver", { enumerable: true, get: function () { return wesl_1.createWeslResolver; } });
var provider_1 = require("./provider");
Object.defineProperty(exports, "wgsl", { enumerable: true, get: function () { return provider_1.wgsl; } });
var normalise_1 = require("./normalise");
Object.defineProperty(exports, "normaliseWgsl", { enumerable: true, get: function () { return normalise_1.normaliseWgsl; } });
