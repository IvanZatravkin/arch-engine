"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.runQuery = void 0;
/** Purpose: The `arch-engine query` command: capture a revision or directory, open the engine, print one bounded JSON answer. */
const node_fs_1 = __importDefault(require("node:fs"));
const engine_1 = require("../engine");
const args_1 = require("./args");
const input_1 = require("./input");
const USAGE = "Usage: arch-engine query [--rev REV [--repo DIR] [--history-base BASE] [--profile FILE [--source-root DIR] | --runtime-manifest FILE] | --dir DIR] [--tsconfig FILE] [--cache-dir DIR] [--one | --explain | --expect N | --inspect] [--limit N] '<steps JSON>' | @steps.json";
const bounded = (result, limit) => ({
    ...result,
    items: result.items.slice(0, limit),
    ...(result.items.length > limit ? { truncated: result.items.length - limit } : {}),
    limits: result.limits.slice(0, limit),
    ...(result.limits.length > limit ? { limitsTruncated: result.limits.length - limit } : {}),
});
const boundedInspect = ({ result, touched, selection }, max) => ({
    result: bounded(result, max),
    touched: { entities: touched.entities.slice(0, max), relations: touched.relations.slice(0, max),
        ...(touched.entities.length > max ? { entitiesTruncated: touched.entities.length - max } : {}),
        ...(touched.relations.length > max ? { relationsTruncated: touched.relations.length - max } : {}),
    },
    ...(selection === undefined ? {} : { selection: selection.slice(0, max) }),
    ...(selection !== undefined && selection.length > max ? { selectionTruncated: selection.length - max } : {}),
});
const print = (value) => {
    process.stdout.write(`${JSON.stringify(value)}\n`);
};
/** Exit 0: an answer. 1: the query ran and its answer was none, several, not collected or not as expected. 2: bad steps or bad input. */
const runQuery = async (argv) => {
    try {
        const flags = (0, args_1.parseFlags)(argv, [...input_1.INPUT_FLAGS, ...input_1.EVIDENCE_FLAGS, "--expect", "--limit"], ["--one", "--explain", "--inspect"]);
        if (flags.positional.length !== 1)
            throw new args_1.UsageError("Give exactly one steps argument.");
        const modes = [...flags.switches, ...(flags.values.has("--expect") ? ["--expect"] : [])];
        if (modes.length > 1)
            throw new args_1.UsageError("Use only one of --one, --explain, --expect and --inspect.");
        const limit = (0, args_1.nonNegative)(flags, "--limit", 50);
        const expected = (0, args_1.nonNegative)(flags, "--expect", 0);
        const steps = flags.positional[0];
        const text = steps.startsWith("@") ? node_fs_1.default.readFileSync(steps.slice(1), "utf8") : steps;
        const parsedSteps = (0, engine_1.parseQuery)(text);
        const { engine } = await (0, input_1.openInput)(flags, parsedSteps);
        const query = engine.fromJSON(parsedSteps);
        if (modes[0] === "--explain")
            print(query.explain());
        else if (modes[0] === "--inspect")
            print(boundedInspect(query.inspect(), limit));
        else if (modes[0] === "--expect") {
            const expectation = query.expect(expected);
            print(expectation);
            return expectation.ok ? 0 : 1;
        }
        else
            print(bounded(modes[0] === "--one" ? query.oneResult() : query.all(), limit));
        return 0;
    }
    catch (error) {
        if (error instanceof engine_1.QueryError && error.code !== "invalid-step") {
            print({ error: error.toJSON(), v: 1 });
            process.stderr.write(`${error.message}\n`);
            return 1;
        }
        process.stderr.write(`${error.message}\n${error instanceof args_1.UsageError || error instanceof engine_1.QueryError ? `${USAGE}\n` : ""}`);
        return 2;
    }
};
exports.runQuery = runQuery;
