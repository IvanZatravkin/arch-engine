"use strict";
/** Purpose: Define the generic diagnostic shape and rule contract. */
Object.defineProperty(exports, "__esModule", { value: true });
exports.isSourceFile = exports.runArchitecture = exports.collectArchitectureFacts = exports.finding = void 0;
const finding = (ruleId, filePath, what, why, how, line, column) => ({
    how,
    ruleId,
    source: { column, filePath, line },
    what,
    why,
});
exports.finding = finding;
var runner_1 = require("./runner");
Object.defineProperty(exports, "collectArchitectureFacts", { enumerable: true, get: function () { return runner_1.collectArchitectureFacts; } });
Object.defineProperty(exports, "runArchitecture", { enumerable: true, get: function () { return runner_1.runArchitecture; } });
var source_globs_1 = require("./source-globs");
Object.defineProperty(exports, "isSourceFile", { enumerable: true, get: function () { return source_globs_1.isSourceFile; } });
