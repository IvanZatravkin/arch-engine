/** Purpose: Installed declarations are external inputs with their own provenance and lifetime. */
import { describe, expect, it } from "@jest/globals";
import { type RootedPath, ScriptKind } from "typescript7/ast";
import { ModuleKind } from "typescript7/sync";

import { SnapshotFileSystem, snapshotFromFiles, type DependencyView } from "../snapshot";
import { dependencyInputs } from "./ts7-dependency-view";
import { closedFileSystem } from "./ts7-host-files";
import { hostForSession, withQuerySession } from "./ts7-session";
import { isChecked, selectedSource, syntaxPosition, withSyntaxSource } from "./ts7-session-syntax";
import { comesFromPackage, identitiesOf } from "./ts7-symbols";

const snapshot = snapshotFromFiles({
  "app.ts": "import { Thing } from '@scope/pkg'; export const made = new Thing();",
  "helper.ts": "export const api = 42;",
});
const entry = `${snapshot.root}/node_modules/@scope/pkg`;
const external = "/store/pkg";
const packageFiles = new Map([
  [`${entry}/package.json`, JSON.stringify({ name: "@scope/pkg", types: "index.d.ts" })],
  [`${entry}/index.d.ts`, "export declare class Thing { value: number; }"],
]);
const view: DependencyView = {
  fileExists: (name) => packageFiles.has(name),
  directoryExists: (name) => [entry, `${snapshot.root}/node_modules`, `${snapshot.root}/node_modules/@scope`].includes(name),
  realpath: (name) => name.replace(entry, external),
  readDirectory: () => [],
  readFile: (name) => packageFiles.get(name),
};
const sourceModules = [{ filePath: "app.ts", kind: "production" }] as const;
const shared = { review: true, sourceModules, supportPaths: [], declarationPaths: [] };

describe("closed dependency lookups", () => {
  it("binds a scoped package through its logical path without selecting or classifying it as a library", () => {
    const files = new SnapshotFileSystem(snapshot, view);
    const dependency = withQuerySession({ ...shared, files }, (session) => {
      const main = session.sourceFor("app.ts")!;
      const [imported] = main.imports;
      expect(session.resolutionOf(imported)).toEqual({ state: "external", file: "node_modules/@scope/pkg/index.d.ts" });
      expect(session.sourceFor("node_modules/@scope/pkg/index.d.ts")).toBeUndefined();
      const host = hostForSession(session);
      const source = host.program.getSourceFile(`${external}/index.d.ts`)!;
      expect(source).toBeDefined();
      expect(source.fileName).toBe(`${external}/index.d.ts`);
      expect(host.dependencyPathOf(source)).toBe("node_modules/@scope/pkg/index.d.ts");
      expect(session.dependencyPathOf(source)).toBe("node_modules/@scope/pkg/index.d.ts");
      expect(session.dependencyPathOf(main)).toBeUndefined();
      expect(session.pathOf(source)).toBeUndefined();
      expect([...host.sources.keys()]).toEqual(["app.ts"]);
      expect(session.isLibrary(source)).toBe(false);
      expect(session.isDependency(source)).toBe(true);
      const declaration = source.statements[0];
      if (!session.ast.isClassDeclaration(declaration) || !declaration.name) throw new Error("Expected a named class.");
      expect(session.positionOf(declaration).file).toBe("node_modules/@scope/pkg/index.d.ts");
      expect(identitiesOf(session, declaration.name, files.root)).toEqual([
        { file: "node_modules/@scope/pkg/index.d.ts", symbol: "Thing" },
      ]);
      expect(comesFromPackage(session, declaration.name, "@scope/pkg")).toBe(true);
      expect(comesFromPackage(session, declaration.name, "@scope/other")).toBe(false);
      expect(session.diagnostics([main])[0]).toEqual([]);
      return source;
    });
    withQuerySession({ ...shared, files }, (session) => {
      expect(session.isDependency(dependency)).toBe(false);
      expect(hostForSession(session).dependencyPathOf(dependency)).toBeUndefined();
      expect(session.dependencyPathOf(dependency)).toBeUndefined();
      expect(() => session.types([dependency])).toThrow("different query session");
    });
  });

  it("allows observed aliases only and refuses collisions with captured files", () => {
    const file = `${snapshot.root}/app.ts`;
    const captured = new Map([[file, "export {};"]]);
    const reads: string[] = [];
    const inputs = dependencyInputs(new SnapshotFileSystem(snapshot, {
      ...view,
      readFile: (name) => { reads.push(name); return view.readFile(name); },
      realpath: (name) => name.endsWith("package.json") ? file : view.realpath(name),
    }), captured, new Map(), closedFileSystem(captured));
    const realpath = inputs.callbacks.realpath;
    if (typeof realpath !== "function") throw new Error("Expected the installed dependency callback.");
    expect(inputs.materialize(`${external}/index.d.ts`)).toBeUndefined();
    expect(inputs.materialize(file)).toBeUndefined();
    expect(reads).toEqual([]);
    expect(realpath(entry as RootedPath)).toBe(external);
    expect(inputs.pathOf(`${external}/index.d.ts`)).toBeUndefined();
    for (let i = 0; i < 2; i++) expect(inputs.materialize(`${external}/index.d.ts`)).toBe(`${entry}/index.d.ts`);
    expect(inputs.materialize(`${external}/../other/index.d.ts`)).toBeUndefined();
    expect(inputs.pathOf(`${external}/index.d.ts`)).toBe("node_modules/@scope/pkg/index.d.ts");
    expect(reads).toEqual([`${entry}/index.d.ts`]);
    expect(() => realpath(`${entry}/package.json` as RootedPath)).toThrow("conflicts with captured bytes");
  });

  it.each(["js", "jsx", "mjs", "cjs"])("retains selected .%s syntax once and keeps it out of semantic queries", (ext) => {
    const filePath = `src/app.${ext}`;
    const files = new SnapshotFileSystem(snapshotFromFiles({
      [filePath]: "\r\nconst item = require('../helper');", "helper.ts": "export {};",
    }));
    const input = {
      ...shared, files, compilerOptions: { allowJs: false }, review: false,
      sourceModules: [{ filePath, kind: "production" as const }],
    };
    const stale = withQuerySession(input, (session) => {
      const source = selectedSource(session, filePath);
      expect(selectedSource(session, files.absolute(filePath))).toBe(source);
      expect(session.sourceFor(filePath)).toBeUndefined();
      expect(isChecked(session, source)).toBe(false);
      expect(syntaxPosition(session, source.statements[0])).toMatchObject({ file: filePath, line: 2, column: 1 });
      expect(() => session.positionOf(source)).toThrow("different query session");
      expect(() => session.symbols([source])).toThrow("different query session");
      expect(() => session.resolutionOf(source)).toThrow("different query session");
      const host = hostForSession(session);
      expect(host.resolveFrom(filePath, "../helper", ModuleKind.CommonJS)).toEqual({ file: "helper.ts", state: "internal" });
      expect(() => host.resolveFrom("../else.ts", "./helper", ModuleKind.CommonJS)).toThrow("outside the capture");
      return source;
    });
    withQuerySession({ ...input, compilerOptions: { allowJs: true } }, (session) => {
      const checked = selectedSource(session, filePath);
      expect(isChecked(session, checked)).toBe(true);
      expect(session.sourceFor(filePath)).toBe(checked);
      expect(() => syntaxPosition(session, stale)).toThrow("different query session");
    });
  });

  it("parses detached TSX with a caller-selected syntax kind", () => {
    expect(withSyntaxSource("const item = <View/>;", ScriptKind.TSX, (source) =>
      [source.scriptKind, source.statements[0].getText()])).toEqual([ScriptKind.TSX, "const item = <View/>;"]);
  });
});
