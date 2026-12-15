import path from "node:path";
import { fileURLToPath } from "node:url";

import { finding } from "arch-engine/core";
import { openEngine, typescript } from "arch-engine/engine";
import { runGate } from "arch-engine/gate";
import { captureDirectory } from "arch-engine/snapshot";

const directory = path.dirname(fileURLToPath(import.meta.url));

const workerNoDom = {
  id: "worker-no-dom",
  scope: (query) => query.files("src/worker/**"),
  target: (query) => query.files("src/dom/**"),
  minPopulation: 1,
  locations: ["src/dom/**"],
  check(_subjects, view) {
    const reached = view.query().files("src/worker/**").reachable().files("src/dom/**").all();
    return reached.items.map((mod) =>
      finding(
        "worker-no-dom",
        mod.location.file,
        `worker/** transitively reaches ${mod.location.file}`,
        "Workers have no DOM and must stay isolated from src/dom/**.",
        "Move shared logic out of src/dom/**.",
      ),
    );
  },
};

const evaluateFixture = (name) => {
  const fixtureDir = path.join(directory, "fixtures", name);
  const snapshot = captureDirectory(fixtureDir, name);
  const engine = openEngine(snapshot, {
    cache: false,
    providers: [typescript({ tsconfig: "tsconfig.json" })],
  });
  const findings = [];
  const rule = {
    ...workerNoDom,
    check(subjects, view) {
      const found = workerNoDom.check(subjects, view);
      findings.push(...found);
      return found;
    },
  };
  const census = runGate(engine, {
    rules: [rule],
    gating: ["worker-no-dom"],
    failOn: { incomplete: true },
  });
  const row = census.rules[0];
  return {
    flag: row.flag,
    population: row.population,
    minPopulation: row.minPopulation ?? null,
    incomplete: row.incomplete,
    notCollected: row.notCollected,
    findings: findings.map(({ rule: ruleId, source, what }) => ({ rule: ruleId, file: source.filePath, what })),
    failures: census.failures,
    coverage: {
      modules: census.coverage.kinds.modules,
      importEdges: census.coverage.kinds.importEdges,
    },
  };
};

const output = {
  transitiveViolation: evaluateFixture("transitive-hit"),
  emptyScope: evaluateFixture("empty-scope"),
  unresolvedImport: evaluateFixture("unresolved-import"),
};

process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
