"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.runRustArchitecture = exports.topLevelModule = exports.hierarchyFindings = exports.fileLinesFindings = exports.DEFAULT_MAX_FILE_LINES = void 0;
/** Purpose: Export opt-in architecture rules over engine-collected facts. */
var file_lines_1 = require("./file-lines");
Object.defineProperty(exports, "DEFAULT_MAX_FILE_LINES", { enumerable: true, get: function () { return file_lines_1.DEFAULT_MAX_FILE_LINES; } });
Object.defineProperty(exports, "fileLinesFindings", { enumerable: true, get: function () { return file_lines_1.fileLinesFindings; } });
var hierarchy_1 = require("./hierarchy");
Object.defineProperty(exports, "hierarchyFindings", { enumerable: true, get: function () { return hierarchy_1.hierarchyFindings; } });
Object.defineProperty(exports, "topLevelModule", { enumerable: true, get: function () { return hierarchy_1.topLevelModule; } });
var rust_1 = require("./rust");
Object.defineProperty(exports, "runRustArchitecture", { enumerable: true, get: function () { return rust_1.runRustArchitecture; } });
