"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.runGate = exports.isScoped = exports.limitCensus = exports.formatCensus = exports.FLAGS = exports.matchBaseline = void 0;
/** Purpose: Expose the rule gate: scoped rules, one runner that owns the gate's composition, the shared baseline and the census. */
var baseline_1 = require("./baseline");
Object.defineProperty(exports, "matchBaseline", { enumerable: true, get: function () { return baseline_1.matchBaseline; } });
var census_1 = require("./census");
Object.defineProperty(exports, "FLAGS", { enumerable: true, get: function () { return census_1.FLAGS; } });
var format_1 = require("./format");
Object.defineProperty(exports, "formatCensus", { enumerable: true, get: function () { return format_1.formatCensus; } });
Object.defineProperty(exports, "limitCensus", { enumerable: true, get: function () { return format_1.limitCensus; } });
var rule_1 = require("./rule");
Object.defineProperty(exports, "isScoped", { enumerable: true, get: function () { return rule_1.isScoped; } });
var run_1 = require("./run");
Object.defineProperty(exports, "runGate", { enumerable: true, get: function () { return run_1.runGate; } });
