import { spawnSync } from "node:child_process";
import path from "node:path";

interface ExerciseLocation {
  readonly file: string;
  readonly line: number;
  readonly endLine?: number;
  readonly text?: string;
}

interface Snapshot {
  readonly files: Readonly<Record<string, string>>;
  readonly label: string;
}

interface ConfinedSolver {
  readonly kind: string;
  readonly solve: (...args: never[]) => unknown;
}

export interface SolverOutcome<TTaskId extends string = string> {
  readonly taskId: TTaskId;
  readonly actual?: ExerciseLocation;
  readonly queryCalls: readonly { readonly steps: readonly unknown[]; readonly items: readonly ExerciseLocation[] }[];
  readonly reason?: string;
}

const solverSource = (solver: ConfinedSolver, engineRoot: string): string => {
  const method = solver.solve.toString();
  const declaration = /^(?:async\s+)?solve\s*\(/u.test(method) ? `({${method}})` : `({ solve: (${method}) })`;
  return `
    const fs = process.getBuiltinModule("node:fs");
    const _nodefs = { default: fs };
    const _nodepath = { default: process.getBuiltinModule("node:path") };
    const __name = fn => fn;
    let inputText = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", chunk => { inputText += chunk; });
    process.stdin.on("end", async () => {
    const input = JSON.parse(inputText);
    const taskQueries = input.querySteps;
    const solver = Object.assign(${declaration}, { kind: ${JSON.stringify(solver.kind)} });
    const reader = { listFiles: () => Object.keys(input.files).sort(), readFile: file => { if (!Object.hasOwn(input.files, file)) throw new Error("Snapshot read denied outside captured files: " + file); return input.files[file]; } };
    const { snapshotFromFiles } = require(${JSON.stringify(path.join(engineRoot, "snapshot/snapshot.js"))});
    const { openEngine, rust, typescript } = require(${JSON.stringify(path.join(engineRoot, "engine/open.js"))});
    const { rustParserWasmPath } = require(${JSON.stringify(path.join(engineRoot, "rust/wasm.js"))});
    const { Parser, Language } = require("web-tree-sitter");
    await Parser.init();
    const parser = new Parser();
    parser.setLanguage(await Language.load(fs.readFileSync(rustParserWasmPath())));
    const engine = openEngine(snapshotFromFiles(input.files, input.label), {
      cache: false, providers: [typescript({ tsconfig: "tsconfig.json" }), rust({ parser })],
    });
    const outcomes = await Promise.all(input.tasks.map(async taskId => {
      const queryCalls = [];
      const runner = { fromJSON(steps) { const query = engine.fromJSON(steps); queryCalls.push({ steps, items: query.all().items.map(({ location }) => ({ file: location.file, line: location.line, endLine: location.endLine })) }); return query; } };
      try {
        const actual = await solver.solve(taskId, solver.kind === "query" ? runner : reader);
        return { taskId, actual, queryCalls };
      } catch (error) {
        return { taskId, queryCalls, reason: error instanceof Error ? error.message : String(error) };
      }
    }));
    process.stdout.write(JSON.stringify(outcomes));
    });`;
};

export const runSolverProcess = <TTaskId extends string>(
  solver: ConfinedSolver,
  snapshot: Snapshot,
  tasks: readonly TTaskId[],
  querySteps: Readonly<Record<string, readonly unknown[]>>,
): readonly SolverOutcome<TTaskId>[] => {
  const engineRoot = path.resolve(process.cwd(), "dist/cjs");
  const dependencyRoot = path.resolve(process.cwd(), "node_modules");
  const child = spawnSync(process.execPath, [
    "--permission", `--allow-fs-read=${engineRoot}`, `--allow-fs-read=${dependencyRoot}`,
    "-e", solverSource(solver, engineRoot),
  ], {
    encoding: "utf8",
    input: JSON.stringify({ files: snapshot.files, label: snapshot.label, querySteps, tasks }),
    timeout: 10_000,
  });
  if (child.error !== undefined) throw child.error;
  if (child.status !== 0) throw new Error(child.stderr || `Solver process exited ${child.status ?? child.signal}`);
  return JSON.parse(child.stdout) as SolverOutcome<TTaskId>[];
};
