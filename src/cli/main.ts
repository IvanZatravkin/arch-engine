#!/usr/bin/env node
/** Purpose: Dispatch `arch-engine <command>`: `query`, `owners`, and `rules diagnose`. */
import { runOwners } from "./owners";
import { runDiagnose } from "./rules";
import { runQuery } from "./query";

const [command, ...rest] = process.argv.slice(2);
const run = command === "query" ? runQuery(rest)
  : command === "owners" ? runOwners(rest)
  : command === "rules" && rest[0] === "diagnose" ? runDiagnose(rest.slice(1))
  : undefined;
if (run === undefined) {
  process.stderr.write("Usage: arch-engine query [options] '<steps JSON>' | @steps.json\n       arch-engine owners [options]\n       arch-engine rules diagnose --rules FILE [options]\n");
  process.exitCode = 2;
} else {
  run.then((code) => {
    process.exitCode = code;
  });
}
