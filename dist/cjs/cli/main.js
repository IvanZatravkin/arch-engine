#!/usr/bin/env node
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
/** Purpose: Dispatch `arch-engine <command>`: `query`, `owners`, and `rules diagnose`. */
const owners_1 = require("./owners");
const rules_1 = require("./rules");
const query_1 = require("./query");
const [command, ...rest] = process.argv.slice(2);
const run = command === "query" ? (0, query_1.runQuery)(rest)
    : command === "owners" ? (0, owners_1.runOwners)(rest)
        : command === "rules" && rest[0] === "diagnose" ? (0, rules_1.runDiagnose)(rest.slice(1))
            : undefined;
if (run === undefined) {
    process.stderr.write("Usage: arch-engine query [options] '<steps JSON>' | @steps.json\n       arch-engine owners [options]\n       arch-engine rules diagnose --rules FILE [options]\n");
    process.exitCode = 2;
}
else {
    run.then((code) => {
        process.exitCode = code;
    });
}
