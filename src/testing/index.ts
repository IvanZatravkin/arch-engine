/** Purpose: Build generic temporary typed source trees for architecture tests, captured once into a snapshot. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { Project } from "ts-morph";

import { loadQueryProject, type QueryContext, type SourceModuleInput, type SourceModuleKind } from "../querying";
import { SnapshotFileSystem, captureDirectory, installedDependencyTypes } from "../snapshot";

type FixtureOptions = {
  readonly layers?: readonly { name: string; root: string }[];
  readonly sourceRoots?: readonly string[];
};

const fixtureConfig = {
  compilerOptions: {
    baseUrl: ".",
    jsx: "react-jsx",
    module: "ESNext",
    moduleResolution: "Bundler",
    paths: { "@/*": ["src/*"] },
    strict: true,
    target: "ES2022",
  },
  include: ["src/**/*", "architecture/**/*"],
};

const fixtureModuleKind = (filePath: string): SourceModuleKind => {
  if (/\.(?:test|spec)\.[jt]sx?$/u.test(filePath)) return "test";
  if (/\.stories\.[jt]sx?$/u.test(filePath)) return "story";
  if (/^src\/generated\//u.test(filePath)) return "generated";
  return "production";
};

export const withArchitectureFixture = <T>(
  files: Readonly<Record<string, string>>,
  inspect: (context: QueryContext & { readonly project: Project }) => T,
  options: FixtureOptions = {},
): T => {
  const rootDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "architecture-query-"));
  try {
    fs.writeFileSync(path.join(rootDirectory, "tsconfig.json"), JSON.stringify(fixtureConfig));
    for (const [filePath, source] of Object.entries(files)) {
      const absolutePath = path.join(rootDirectory, filePath);
      fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
      fs.writeFileSync(absolutePath, source);
    }
    const sourceRoots = options.sourceRoots ?? ["src"];
    const sourceModules: SourceModuleInput[] = Object.keys(files)
      .filter((filePath) => sourceRoots.some((root) => root === "." || filePath === root || filePath.startsWith(`${root}/`)))
      .map((filePath) => ({ filePath, kind: fixtureModuleKind(filePath) }))
      .sort((left, right) => left.filePath.localeCompare(right.filePath));
    const snapshot = new SnapshotFileSystem(captureDirectory(rootDirectory, "fixture", { capture: () => true }), installedDependencyTypes());
    return inspect({
      files: snapshot,
      includeSymbolRelations: true,
      layers: (options.layers ?? [{ name: "source", root: "src" }]).map((layer) => ({
        ...layer,
        root: path.join(snapshot.root, layer.root),
      })),
      project: loadQueryProject(snapshot, "tsconfig.json", sourceModules),
      rootDirectory: snapshot.root,
      sourceModules,
      sourceRoots,
    });
  } finally {
    fs.rmSync(rootDirectory, { force: true, recursive: true });
  }
};
