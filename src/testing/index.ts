/** Purpose: Build generic temporary typed source trees for architecture tests, captured once into a snapshot. */
import path from "node:path";
import type { RawCompilerOptions } from "typescript7/sync";

import type { QueryContext, SourceModuleInput, SourceModuleKind } from "../querying";
import { withQuerySession } from "../querying/ts7-session";
import { SnapshotFileSystem, captureDirectory, installedDependencyTypes } from "../snapshot";
import { openFixtureDirectory } from "./fixture-directory";

type FixtureOptions = {
  readonly compilerOptions?: RawCompilerOptions;
  readonly supportPaths?: readonly string[];
  readonly layers?: readonly { name: string; root: string }[];
  readonly sourceRoots?: readonly string[];
};

const fixtureModuleKind = (filePath: string): SourceModuleKind => {
  if (/\.(?:test|spec)\.[jt]sx?$/u.test(filePath)) return "test";
  if (/\.stories\.[jt]sx?$/u.test(filePath)) return "story";
  if (/^src\/generated\//u.test(filePath)) return "generated";
  return "production";
};

export const withArchitectureFixture = <T>(
  files: Readonly<Record<string, string>>,
  inspect: (context: QueryContext) => T,
  options: FixtureOptions = {},
): T => {
  const { rootDirectory, close } = openFixtureDirectory(files);
  try {
    const sourceRoots = options.sourceRoots ?? ["src"];
    const sourceModules: SourceModuleInput[] = Object.keys(files)
      .filter((filePath) => /\.[cm]?[jt]sx?$/iu.test(filePath))
      .filter((filePath) => sourceRoots.some((root) => root === "." || filePath === root || filePath.startsWith(`${root}/`)))
      .map((filePath) => ({ filePath, kind: fixtureModuleKind(filePath) }))
      .sort((left, right) => left.filePath.localeCompare(right.filePath));
    const snapshot = new SnapshotFileSystem(captureDirectory(rootDirectory, "fixture", { capture: () => true }), installedDependencyTypes());
    const context = {
      files: snapshot,
      includeSymbolRelations: true,
      layers: (options.layers ?? [{ name: "source", root: "src" }]).map((layer) => ({
        ...layer,
        root: path.join(snapshot.root, layer.root),
      })),
      rootDirectory: snapshot.root,
      sourceModules,
      sourceRoots,
    };
    return withQuerySession({
      files: snapshot, sourceModules,
      tsconfig: "tsconfig.json", review: false, supportPaths: options.supportPaths ?? [], declarationPaths: [],
      compilerOptions: options.compilerOptions,
    }, (session) => inspect({ ...context, session }));
  } finally {
    close();
  }
};
