/** Purpose: The `arch-engine query` command: capture a revision or directory, open the engine, print one bounded JSON answer. */
import fs from "node:fs";

import { QueryError, parseQuery, type Entity, type Query, type Result } from "../engine";

import { UsageError, nonNegative, parseFlags } from "./args";
import { EVIDENCE_FLAGS, INPUT_FLAGS, openInput } from "./input";

const USAGE = "Usage: arch-engine query [--rev REV [--repo DIR] [--history-base BASE] [--profile FILE [--source-root DIR] | --runtime-manifest FILE] | --dir DIR] [--tsconfig FILE] [--cache-dir DIR] [--one | --explain | --expect N | --inspect] [--limit N] '<steps JSON>' | @steps.json";

const bounded = (result: Result<Entity>, limit: number): Result<Entity> => ({
  ...result,
  items: result.items.slice(0, limit),
  ...(result.items.length > limit ? { truncated: result.items.length - limit } : {}),
  limits: result.limits.slice(0, limit),
  ...(result.limits.length > limit ? { limitsTruncated: result.limits.length - limit } : {}),
});

const boundedInspect = ({ result, touched, selection }: ReturnType<Query["inspect"]>, max: number): unknown => ({
  result: bounded(result, max),
  touched: { entities: touched.entities.slice(0, max), relations: touched.relations.slice(0, max),
    ...(touched.entities.length > max ? { entitiesTruncated: touched.entities.length - max } : {}),
    ...(touched.relations.length > max ? { relationsTruncated: touched.relations.length - max } : {}),
  },
  ...(selection === undefined ? {} : { selection: selection.slice(0, max) }),
  ...(selection !== undefined && selection.length > max ? { selectionTruncated: selection.length - max } : {}),
});

const print = (value: unknown): void => {
  process.stdout.write(`${JSON.stringify(value)}\n`);
};

/** Exit 0: an answer. 1: the query ran and its answer was none, several, not collected or not as expected. 2: bad steps or bad input. */
export const runQuery = async (argv: readonly string[]): Promise<number> => {
  try {
    const flags = parseFlags(argv, [...INPUT_FLAGS, ...EVIDENCE_FLAGS, "--expect", "--limit"], ["--one", "--explain", "--inspect"]);
    if (flags.positional.length !== 1) throw new UsageError("Give exactly one steps argument.");
    const modes = [...flags.switches, ...(flags.values.has("--expect") ? ["--expect"] : [])];
    if (modes.length > 1) throw new UsageError("Use only one of --one, --explain, --expect and --inspect.");
    const limit = nonNegative(flags, "--limit", 50);
    const expected = nonNegative(flags, "--expect", 0);
    const steps = flags.positional[0];
    const text = steps.startsWith("@") ? fs.readFileSync(steps.slice(1), "utf8") : steps;
    const parsedSteps = parseQuery(text);
    const { engine } = await openInput(flags, parsedSteps);
    const query = engine.fromJSON(parsedSteps);
    if (modes[0] === "--explain") print(query.explain());
    else if (modes[0] === "--inspect") print(boundedInspect(query.inspect(), limit));
    else if (modes[0] === "--expect") {
      const expectation = query.expect(expected);
      print(expectation);
      return expectation.ok ? 0 : 1;
    } else print(bounded(modes[0] === "--one" ? query.oneResult() : query.all(), limit));
    return 0;
  } catch (error) {
    if (error instanceof QueryError && error.code !== "invalid-step") {
      print({ error: error.toJSON(), v: 1 });
      process.stderr.write(`${error.message}\n`);
      return 1;
    }
    process.stderr.write(`${(error as Error).message}\n${error instanceof UsageError || error instanceof QueryError ? `${USAGE}\n` : ""}`);
    return 2;
  }
};
