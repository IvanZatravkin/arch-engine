/** Purpose: The `arch-engine rules diagnose` command: run a project's gate over a captured revision and print its census. */
import path from "node:path";

import { formatCensus, limitCensus, runGate, type GateConfig } from "../gate";

import { UsageError, nonNegative, parseFlags } from "./args";
import { INPUT_FLAGS, openInput } from "./input";

const USAGE = "Usage: arch-engine rules diagnose --rules FILE [--rev REV [--repo DIR] | --dir DIR] [--tsconfig FILE] [--cache-dir DIR] [--json] [--limit N]";

/** The project's own gate module (`gate`, `default` or `module.exports`), trusted like a lint config: it runs in this process. */
const loadGate = (file: string): GateConfig => {
  const loaded = require(path.resolve(file)) as Record<string, unknown>;
  const config = (loaded.gate ?? loaded.default ?? loaded) as Partial<GateConfig>;
  if (!Array.isArray(config.rules) || !Array.isArray(config.gating)) throw new UsageError(`${file} must export a gate: { rules, gating, … }.`);
  return config as GateConfig;
};

/** Exit 0: the census ran and the gate passes. 1: the gate fails. 2: bad flags or input. */
export const runDiagnose = async (argv: readonly string[]): Promise<number> => {
  try {
    const flags = parseFlags(argv, [...INPUT_FLAGS, "--rules", "--limit"], ["--json"]);
    const file = flags.values.get("--rules");
    if (file === undefined || flags.positional.length > 0) throw new UsageError("Give --rules FILE and no other argument.");
    const limit = nonNegative(flags, "--limit", 50);
    const config = loadGate(file);
    const { engine, snapshot } = await openInput(flags);
    const census = limitCensus(runGate(engine, config, () => {
      if (config.model === undefined) throw new UsageError(`${file} has legacy rules but no \`model\` to build their facts.`);
      return config.model(snapshot);
    }), limit);
    process.stdout.write(flags.switches.has("--json") ? `${JSON.stringify(census)}\n` : `${formatCensus(census)}\n`);
    return census.failures.length === 0 ? 0 : 1;
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n${error instanceof UsageError ? `${USAGE}\n` : ""}`);
    return 2;
  }
};
