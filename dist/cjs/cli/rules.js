"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.runDiagnose = void 0;
/** Purpose: The `arch-engine rules diagnose` command: run a project's gate over a captured revision and print its census. */
const node_path_1 = __importDefault(require("node:path"));
const gate_1 = require("../gate");
const args_1 = require("./args");
const input_1 = require("./input");
const USAGE = "Usage: arch-engine rules diagnose --rules FILE [--rev REV [--repo DIR] | --dir DIR] [--tsconfig FILE] [--cache-dir DIR] [--json] [--limit N]";
/** The project's own gate module (`gate`, `default` or `module.exports`), trusted like a lint config: it runs in this process. */
const loadGate = (file) => {
    const loaded = require(node_path_1.default.resolve(file));
    const config = (loaded.gate ?? loaded.default ?? loaded);
    if (!Array.isArray(config.rules) || !Array.isArray(config.gating))
        throw new args_1.UsageError(`${file} must export a gate: { rules, gating, … }.`);
    return config;
};
/** Exit 0: the census ran and the gate passes. 1: the gate fails. 2: bad flags or input. */
const runDiagnose = async (argv) => {
    try {
        const flags = (0, args_1.parseFlags)(argv, [...input_1.INPUT_FLAGS, "--rules", "--limit"], ["--json"]);
        const file = flags.values.get("--rules");
        if (file === undefined || flags.positional.length > 0)
            throw new args_1.UsageError("Give --rules FILE and no other argument.");
        const limit = (0, args_1.nonNegative)(flags, "--limit", 50);
        const config = loadGate(file);
        const { engine, snapshot } = await (0, input_1.openInput)(flags);
        const census = (0, gate_1.limitCensus)((0, gate_1.runGate)(engine, config, () => {
            if (config.model === undefined)
                throw new args_1.UsageError(`${file} has legacy rules but no \`model\` to build their facts.`);
            return config.model(snapshot);
        }), limit);
        process.stdout.write(flags.switches.has("--json") ? `${JSON.stringify(census)}\n` : `${(0, gate_1.formatCensus)(census)}\n`);
        return census.failures.length === 0 ? 0 : 1;
    }
    catch (error) {
        process.stderr.write(`${error.message}\n${error instanceof args_1.UsageError ? `${USAGE}\n` : ""}`);
        return 2;
    }
};
exports.runDiagnose = runDiagnose;
