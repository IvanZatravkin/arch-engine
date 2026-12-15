"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.fileLinesFindings = exports.DEFAULT_MAX_FILE_LINES = void 0;
/** Purpose: Enforce consumer-selected physical line-count limits over repository file facts. */
const node_path_1 = __importDefault(require("node:path"));
const core_1 = require("../core");
const querying_1 = require("../querying");
exports.DEFAULT_MAX_FILE_LINES = 250;
const defaultWhy = "Small files keep one responsibility in view, make reviews and navigation faster, and stop unrelated " +
    "concerns from accumulating in one place, matching the 250-line TypeScript file-size limit.";
const defaultHow = "Split the file by responsibility into smaller modules or test files.";
const validatePolicy = (policy) => {
    const maxLines = policy.maxLines ?? exports.DEFAULT_MAX_FILE_LINES;
    if (!Number.isInteger(maxLines) || maxLines < 1)
        throw (0, querying_1.diagnosticError)(`File-lines policy must declare a positive integer maxLines: got ${String(maxLines)}.`, "A limit below 1 or non-integer cannot enforce a meaningful file-size ceiling.", "Set maxLines to a positive integer (default 250) or omit it.");
    return maxLines;
};
const matchesAny = (filePath, globs) => globs.some((pattern) => node_path_1.default.posix.matchesGlob(filePath, pattern));
const shouldCheck = (filePath, policy) => (policy.include === undefined || matchesAny(filePath, policy.include)) &&
    (policy.exclude === undefined || !matchesAny(filePath, policy.exclude));
const fileLinesFindings = (policy, factKey) => (model) => {
    const maxLines = validatePolicy(policy);
    const ruleId = policy.ruleId ?? "file-size";
    const why = policy.guidance?.why ?? defaultWhy;
    const how = (filePath) => {
        const guidance = policy.guidance?.how;
        return typeof guidance === "function" ? guidance(filePath) : guidance ?? defaultHow;
    };
    return model.facts.read(factKey)
        .filter(({ filePath, lineCount }) => shouldCheck(filePath, policy) && lineCount > maxLines)
        .map(({ filePath, lineCount }) => (0, core_1.finding)(ruleId, filePath, `${filePath} has ${String(lineCount)} lines, above the ${String(maxLines)}-line limit (counting blank and comment lines).`, why, how(filePath)));
};
exports.fileLinesFindings = fileLinesFindings;
