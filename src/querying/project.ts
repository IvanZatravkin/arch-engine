/** Purpose: Open one captured TypeScript project with deterministic root registration and no disk access. */
import path from "node:path";

import { Project, ts, type CompilerOptions, type ResolutionHostFactory } from "ts-morph";

import { filesForPattern, isExcludedDirectory } from "../core/source-globs";
import { SnapshotFileSystem, type SnapshotInput } from "../snapshot";
import {
  detectCapturedConfig,
  isDeclarationFile,
  isExcludedPath,
  queryProjectOptions,
  scopeSnapshotFileSystem,
} from "./project-options";
import { snapshotFileSystemHost } from "./snapshot-host";
import { moduleResolutionHost, workspaceResolutionHost } from "./source-resolution";
import { workspaceMembership } from "./workspace-membership";

import type { SourceModuleInput } from "./index";

export interface OpenCapturedProjectOptions {
  readonly autoDetectConfig?: boolean;
  readonly compilerOptions?: CompilerOptions;
  readonly excludePaths?: readonly string[];
  readonly excludedDirectories?: readonly string[];
  readonly globs?: readonly string[];
  readonly mode?: "review";
  readonly onConfigDiagnostics?: (diagnostics: readonly string[]) => void;
  readonly resolutionHost?: ResolutionHostFactory;
  readonly review?: boolean;
  readonly sourceModules?: readonly SourceModuleInput[];
  readonly supportPaths?: readonly string[];
  readonly tsConfigFilePath?: string;
  readonly tsconfig?: string;
}

export interface CapturedProject {
  readonly diagnostics: readonly string[];
  readonly options: CompilerOptions;
  readonly project: Project;
}

const defaultExcludedDirectories = ["dist", "target", "node_modules"] as const;
const sourceExtensionPattern = /\.(?:[cm]?[jt]sx?)$/iu;

const compareStrings = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

const withinRoot = (files: SnapshotFileSystem, filePath: string): string => {
  const absolutePath = path.resolve(files.root, filePath);
  if (files.relative(absolutePath) === undefined) throw new Error(`Typed query path escapes the configured root: ${filePath}`);
  return absolutePath;
};

const registerCapturedFile = (
  files: SnapshotFileSystem,
  host: ts.ModuleResolutionHost,
  project: Project,
  filePath: string,
): void => {
  const absolute = withinRoot(files, filePath);
  if (!files.fileExists(absolute)) throw new Error("the captured source is unavailable");
  const source = project.addSourceFileAtPath(absolute);
  // ts-morph's host omits the format supplied by TypeScript's native host.
  source.compilerNode.impliedNodeFormat = ts.getImpliedNodeFormatForFile(
    source.getFilePath(),
    undefined,
    host,
    project.getCompilerOptions(),
  );
};

const discoverRootFiles = (
  files: SnapshotFileSystem,
  excludedDirectories: readonly string[],
  globs?: readonly string[],
): string[] => {
  if (globs !== undefined) {
    return [...new Set(globs.flatMap((glob) => filesForPattern(files, glob, excludedDirectories)))]
      .filter((filePath) => !isDeclarationFile(filePath))
      .sort(compareStrings);
  }
  return files.listFiles()
    .filter((filePath) =>
      files.text(filePath) !== undefined &&
      sourceExtensionPattern.test(filePath) &&
      !isDeclarationFile(filePath) &&
      !isExcludedDirectory(path.posix.dirname(filePath), excludedDirectories),
    )
    .sort(compareStrings);
};

/** Open a single captured options-only Project over the snapshot host with deterministic root registration. */
export const openCapturedProject = (
  snapshot: SnapshotFileSystem | SnapshotInput,
  options: OpenCapturedProjectOptions = {},
): CapturedProject => {
  const baseFiles = snapshot instanceof SnapshotFileSystem ? snapshot : new SnapshotFileSystem(snapshot);
  const files = scopeSnapshotFileSystem(baseFiles, options.excludePaths);
  const review = options.mode === "review" || options.review === true;
  const explicitConfig = options.tsconfig ?? options.tsConfigFilePath;
  const autoDetect = options.autoDetectConfig ?? review;
  const tsconfig = explicitConfig !== undefined ? explicitConfig : (autoDetect ? detectCapturedConfig(files) : undefined);

  const resolved = queryProjectOptions(files, tsconfig, options.compilerOptions, review);
  options.onConfigDiagnostics?.(resolved.diagnostics);

  const host = moduleResolutionHost(files);
  const customResolutionHost = options.resolutionHost;
  const membership = customResolutionHost === undefined ? workspaceMembership(files) : undefined;
  const resolutionHost: ResolutionHostFactory | undefined = customResolutionHost !== undefined
    ? (_defaultHost, getCompilerOptions) => customResolutionHost(host, getCompilerOptions)
    : membership !== undefined && membership.members.size > 0
      ? () => workspaceResolutionHost(files, host, () => {}, membership)
      : undefined;
  const project = new Project({
    compilerOptions: resolved.compilerOptions,
    // TypeScript preserves the declaring config directory for inherited paths.
    defaultCompilerOptions: { pathsBasePath: files.root },
    fileSystem: snapshotFileSystemHost(files),
    ...(resolutionHost === undefined ? {} : { resolutionHost }),
    skipAddingFilesFromTsConfig: true,
  });

  const excludedDirectories = options.excludedDirectories ?? defaultExcludedDirectories;
  const rootPaths = options.sourceModules !== undefined
    ? [...new Set(options.sourceModules.map(({ filePath }) => filePath))]
        .filter((filePath) => !isExcludedPath(filePath, options.excludePaths ?? []))
        .sort(compareStrings)
    : discoverRootFiles(files, excludedDirectories, options.globs);

  for (const filePath of rootPaths) {
    registerCapturedFile(files, host, project, filePath);
  }

  if (options.supportPaths !== undefined && options.supportPaths.length > 0) {
    const failures = registerQuerySources(files, project, options.supportPaths);
    if (failures.length > 0) {
      throw new Error(`Captured support source unavailable (${failures[0]!.file}): ${failures[0]!.detail}`);
    }
  }

  return {
    diagnostics: resolved.diagnostics,
    options: resolved.compilerOptions,
    project,
  };
};

/** Load only selected modules; config/source paths must remain inside the snapshot root. */
export const loadQueryProject = (
  files: SnapshotFileSystem,
  tsConfigFilePath: string | undefined,
  sourceModules: readonly SourceModuleInput[],
  compilerOptions?: CompilerOptions,
  review = false,
  onConfigDiagnostics?: (diagnostics: readonly string[]) => void,
): Project =>
  openCapturedProject(files, {
    autoDetectConfig: false,
    compilerOptions,
    onConfigDiagnostics,
    review,
    sourceModules,
    tsConfigFilePath,
  }).project;

/** Register explicit captured support sources individually, retaining the project when one path is unavailable. */
export const registerQuerySources = (
  files: SnapshotFileSystem,
  project: Project,
  sourcePaths: readonly string[],
): readonly { readonly file: string; readonly detail: string }[] => {
  const host = moduleResolutionHost(files);
  const failures: { file: string; detail: string }[] = [];
  for (const file of [...new Set(sourcePaths)].sort(compareStrings)) {
    try {
      registerCapturedFile(files, host, project, file);
    } catch (error) {
      failures.push({ detail: (error as Error).message, file });
    }
  }
  return failures;
};
