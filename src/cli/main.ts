#!/usr/bin/env node
/** Purpose: Dispatch `arch-engine <command>`: `query` and `rules diagnose`. */
import { runDiagnose } from "./rules";
import { runQuery } from "./query";

const [command, ...rest] = process.argv.slice(2);
const run = command === "query" ? runQuery(rest) : command === "rules" && rest[0] === "diagnose" ? runDiagnose(rest.slice(1)) : undefined;
if (run === undefined) {
  process.stderr.write("Usage: arch-engine query [options] '<steps JSON>' | @steps.json\n       arch-engine rules diagnose --rules FILE [options]\n");
  process.exitCode = 2;
} else {
  run.then((code) => {
    process.exitCode = code;
  });
}
