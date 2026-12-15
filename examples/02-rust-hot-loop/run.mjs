import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { finding } from "arch-engine/core";
import { openEngine, rust, rustParserWasmPath } from "arch-engine/engine";
import { runGate } from "arch-engine/gate";
import { captureDirectory } from "arch-engine/snapshot";
import { Language, Parser } from "web-tree-sitter";

const require = createRequire(import.meta.url);
const directory = path.dirname(fileURLToPath(import.meta.url));

await Parser.init();
const parser = new Parser();
parser.setLanguage(await Language.load(fs.readFileSync(rustParserWasmPath())));

const isCreatePipeline = (text) => typeof text === "string" && /(?:^|[.:])create_pipeline$/u.test(text);
const isDrawFn = (enclosingFn) => typeof enclosingFn === "string" && enclosingFn.startsWith("draw");

const hotLoopRule = {
  id: "rust-hot-loop-create-pipeline",
  scope: (query) => query.files("src/**"),
  minPopulation: 1,
  check(_subjects, view) {
    const loopCalls = view.query().files("src/**").sites({ kind: "call" }).where({ attrs: { inLoop: true, inCfgTest: false } }).all().items;
    return loopCalls
      .filter((site) => isCreatePipeline(site.text) && isDrawFn(site.attrs?.enclosingFunction))
      .map((site) =>
        finding(
          "rust-hot-loop-create-pipeline",
          site.location.file,
          `${site.text} inside loop of ${String(site.attrs?.enclosingFunction)}`,
          "Creating GPU pipelines inside hot draw loops stalls frames.",
          "Move pipeline creation to initialization outside draw* loops.",
          site.location.line,
        ),
      );
  },
};

const openRust = (name) => {
  const snapshot = captureDirectory(path.join(directory, "fixtures", name), name, {
    capture: (filePath) => filePath.endsWith(".rs") || filePath === "Cargo.toml",
  });
  return openEngine(snapshot, {
    cache: false,
    providers: [rust({ parser, parserKey: `example-rust:${name}` })],
  });
};

const hotEngine = openRust("hot-loop");
const hotFindings = [];
const hotCensus = runGate(hotEngine, {
  rules: [{
    ...hotLoopRule,
    check(subjects, view) {
      const found = hotLoopRule.check(subjects, view);
      hotFindings.push(...found);
      return found;
    },
  }],
  gating: ["rust-hot-loop-create-pipeline"],
  failOn: { incomplete: true },
});

const allCalls = hotEngine.query().files("src/**").sites({ kind: "call" }).all().items.map((site) => ({
  line: site.location.line,
  text: site.text,
  enclosingFn: site.attrs?.enclosingFunction,
  inLoop: site.attrs?.inLoop,
}));

const aliasEngine = openRust("aliased-call");
const aliasSyntactic = hotLoopRule.check([], aliasEngine);
const aliasResolved = aliasEngine.query().files("src/**").sites({ kind: "call", target: { name: "create_pipeline" } }).expect(0);
const aliasGate = runGate(aliasEngine, {
  rules: [{
    id: "rust-resolved-call-check",
    scope: (query) => query.files("src/**"),
    minPopulation: 1,
    check(_subjects, view) {
      view.query().files("src/**").sites({ kind: "call", target: { name: "create_pipeline" } }).all();
      return [];
    },
  }],
  gating: ["rust-resolved-call-check"],
  failOn: { incomplete: true },
});

const output = {
  hotLoop: {
    flag: hotCensus.rules[0].flag,
    failures: hotCensus.failures,
    observedCalls: allCalls,
    findings: hotFindings.map(({ rule: ruleId, source, what }) => ({
      rule: ruleId,
      file: source.filePath,
      line: source.line,
      what,
    })),
  },
  aliasedCallLimit: {
    syntacticMatches: aliasSyntactic.length,
    observedLoopCallsInDraw: aliasEngine.query().files("src/**").sites({ kind: "call" }).where({ attrs: { inLoop: true } }).all().items.map((site) => ({
      line: site.location.line,
      text: site.text,
      enclosingFn: site.attrs?.enclosingFunction,
      inLoop: site.attrs?.inLoop,
    })),
    resolvedExpectZero: {
      ok: aliasResolved.ok,
      count: aliasResolved.count,
      limits: aliasResolved.limits.map(({ kind, provider, detail }) => ({ kind, provider, detail })),
    },
    gateWithFailOnIncomplete: {
      flag: aliasGate.rules[0].flag,
      incomplete: aliasGate.rules[0].incomplete,
      failures: aliasGate.failures,
    },
  },
};

process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
