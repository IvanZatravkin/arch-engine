/** Purpose: Own one synchronous TypeScript program and all its handles for a captured side. */
import path from "node:path";
import { ScriptKind, type Node, type SourceFile } from "typescript7/ast";
import { createFileSystem, createFileSystemFromSnapshot, createFileSystemLayer } from "typescript7/fs";
import {
  API, ScriptTarget, type Checker, type Diagnostic, type Program, type RawCompilerOptions, type ResolutionMode,
} from "typescript7/sync";

import type { SnapshotFileSystem } from "../snapshot";
import { loadTs7Libraries } from "../snapshot/ts7-libraries";
import type { SourceModuleInput } from "./source-tree-facts";
import type { ModuleTarget } from "./typescript-evidence";
import { capturedCompilerOptions } from "./ts7-config";
import { capturedBytes, closedFileSystem, libraryRoots } from "./ts7-host-files";
import { dependencyInputs } from "./ts7-dependency-view";
import { createTs7Resolver } from "./ts7-resolution";

export interface Ts7HostInput {
  readonly files: SnapshotFileSystem;
  readonly sourceModules: readonly SourceModuleInput[];
  readonly tsconfig?: string;
  readonly compilerOptions?: object;
  readonly review: boolean;
  readonly importsOnly?: boolean;
  readonly requireValidConfig?: boolean;
  readonly supportPaths: readonly string[];
  readonly declarationPaths: readonly string[];
}

export interface Ts7Host {
  readonly files: SnapshotFileSystem;
  readonly api: API;
  readonly program: Program;
  readonly checker: Checker;
  readonly sources: ReadonlyMap<string, SourceFile>;
  readonly options: RawCompilerOptions;
  readonly configuredFiles: readonly string[];
  readonly isDependency: (source: SourceFile) => boolean;
  readonly dependencyPathOf: (source: SourceFile) => string | undefined;
  readonly syntaxFor: (file: string) => SourceFile | undefined;
  readonly resolveFrom: (file: string, name: string, mode: ResolutionMode) => ModuleTarget;
  readonly resolutionOf: (literal: Node) => ModuleTarget;
  readonly isLibrary: (source: SourceFile) => boolean;
  readonly diagnostics: readonly string[];
  readonly syntacticDiagnostics: readonly string[];
  readonly supportFailures: readonly { file: string; detail: string }[];
  readonly resolutionLimits: readonly { file: string; detail: string }[];
  readonly resolutionLimitsFor: ReturnType<typeof createTs7Resolver>["limitsFor"];
  readonly baseUrlCompatibility?: "typescript-5.9";
  readonly configError?: string;
}

const selectedRoots = (input: Ts7HostInput, bytes: ReadonlyMap<string, string>) => {
  const roots = new Set<string>();
  const supportFailures: { file: string; detail: string }[] = [];
  const syntaxOnly = (file: string) => input.importsOnly && /\.json$/iu.test(file);
  const add = (file: string, support: boolean, omitRoot = false): void => {
    const absolute = path.resolve(input.files.root, file);
    const detail = input.files.relative(absolute) === undefined ? `Typed query path escapes the configured root: ${file}`
      : !bytes.has(absolute) ? "the captured source is unavailable" : undefined;
    if (detail === undefined) {
      if (!omitRoot) roots.add(absolute);
    } else if (support) supportFailures.push({ file, detail });
    else throw new Error(`Captured source unavailable (${file}): ${detail}`);
  };
  for (const file of input.sourceModules.map(({ filePath }) => filePath).sort()) add(file, false, syntaxOnly(file));
  for (const file of [...new Set(input.supportPaths)].sort()) add(file, true);
  for (const file of [...new Set(input.declarationPaths)].sort()) add(file, false);
  const verify = (sources: ReadonlyMap<string, SourceFile>, options: RawCompilerOptions) => {
    const missing = (file: string) => !sources.has(input.files.relative(file)!);
    const requireRoot = (file: string) => {
      if (missing(file)) throw new Error(`TypeScript omitted a captured program root: ${file}`);
    };
    // Imports can select JSON resources. Disabled JS also supplies syntax outside the checker.
    const requireJs = input.review || (options.allowJs ?? options.checkJs);
    for (const { filePath } of input.sourceModules) {
      if (syntaxOnly(filePath)) continue;
      if (requireJs || !/\.(?:[cm]?js|jsx)$/iu.test(filePath)) requireRoot(filePath);
    }
    for (const file of input.declarationPaths) requireRoot(file);
    for (const file of [...new Set(input.supportPaths)].sort()) {
      if (roots.has(path.resolve(input.files.root, file)) && missing(file)) {
        supportFailures.push({ file, detail: "TypeScript omitted this support file from the program" });
      }
    }
  };
  return { roots: [...roots], supportFailures, verify };
};

const fetchSources = (
  api: API, program: Program, files: SnapshotFileSystem, bytes: ReadonlyMap<string, string>,
): ReadonlyMap<string, SourceFile> => {
  const names = program.getSourceFileNames().filter((name) => bytes.has(name));
  const sources = new Map<string, SourceFile>();
  for (let i = 0; i < names.length; i += 64) {
    const batch = names.slice(i, i + 64);
    const results = api.batch(...batch.map((name) => program.getSourceFile.gen(name)));
    for (const source of results) {
      if (source === undefined) throw new Error("A captured program source could not be materialized.");
      const file = files.relative(source.fileName);
      if (file !== undefined) sources.set(file, source);
    }
  }
  return sources;
};

const syntaxMessages = (files: SnapshotFileSystem, errors: readonly Diagnostic[]) => {
  const affected = new Set<string>();
  const messages = errors.map((error) => {
    const file = error.fileName === undefined ? undefined : files.relative(error.fileName);
    if (file !== undefined) affected.add(file);
    const line = error.startPosition?.line;
    return `${file ?? "<project>"}${line === undefined ? "" : `:${line + 1}`}: ${error.text}`;
  });
  return { messages, syntacticDiagnostics: [...affected].sort() };
};

const syntaxLookup = (
  input: Ts7HostInput, api: API, sources: ReadonlyMap<string, SourceFile>,
  bytes: ReadonlyMap<string, string>, dispose: (release: () => void) => void,
) => {
  const selected = new Set(input.sourceModules.map(({ filePath }) => input.files.relative(filePath)));
  const parsed = new Map<string, SourceFile>();
  return (file: string): SourceFile | undefined => {
    const relative = input.files.relative(file);
    if (relative === undefined) return undefined;
    const known = sources.get(relative) ?? parsed.get(relative);
    if (known || !selected.has(relative) || !/\.(?:[cm]?js|jsx|json)$/iu.test(relative)) return known;
    const absolute = input.files.absolute(relative);
    const text = bytes.get(absolute);
    if (text === undefined) throw new Error(`Captured source unavailable (${relative})`);
    const scriptKind = /\.json$/iu.test(relative) ? ScriptKind.JSON
      : /\.jsx$/iu.test(relative) ? ScriptKind.JSX : ScriptKind.JS;
    const lease = api.createSourceFile(absolute, text, { scriptKind });
    dispose(() => lease.dispose());
    parsed.set(relative, lease.sourceFile);
    return lease.sourceFile;
  };
};

export const acquireTs7Host = (input: Ts7HostInput): { host: Ts7Host; close(): void } => {
  const { files } = input;
  const { executable, libraries, defaultLibPath } = loadTs7Libraries();
  const bytes = capturedBytes(input, libraries);
  const { roots, supportFailures, verify } = selectedRoots(input, bytes);
  const closed = closedFileSystem(bytes);
  const dependencies = files.provenance.dependencyTypes === "installed"
    ? dependencyInputs(files, bytes, libraries, closed) : undefined;
  const api = new API({
    tsserverPath: executable,
    cwd: files.root, fs: dependencies?.callbacks ?? closed, runExternalCode: false, useCaseSensitiveFileNames: true,
  });
  const releases = [() => api.close()];
  const dispose = (release: () => void): void => { releases.push(release); };
  const close = (): void => {
    const errors: unknown[] = [];
    while (releases.length) {
      try { releases.pop()!(); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, "Failed to release TypeScript resources.");
  };
  try {
    let config = capturedCompilerOptions(api, input, bytes);
    if (input.requireValidConfig && config.diagnostics.length) {
      throw new Error(`Invalid TypeScript config (${input.tsconfig}): ${config.diagnostics.join("\n")}`);
    }
    const libFiles = libraryRoots(config.options, libraries, defaultLibPath);
    const options = { ...config.options, lib: undefined, noLib: true };
    const fileSystem = dependencies ? createFileSystemLayer : createFileSystem;
    const bootstrap = api.createSnapshot({ fileSystem: fileSystem([...bytes, ...libraries]) });
    dispose(() => bootstrap.dispose());
    const resolver = createTs7Resolver(api, bootstrap, files, bytes, options, config.baseUrl, dispose, dependencies);
    const snapshot = api.createSnapshot({
      fileSystem: createFileSystemFromSnapshot(bootstrap),
      createPrograms: [{
        rootFiles: [...roots, ...libFiles], compilerOptions: resolver.options, options: { moduleResolver: resolver.moduleResolver },
      }],
    });
    dispose(() => snapshot.dispose());
    const [program] = snapshot.operation.createdPrograms;
    // The parser retains removed targets as numeric values. TS5108 is a program diagnostic.
    const { target } = resolver.options;
    if (target !== undefined && target < ScriptTarget.ES2015) {
      const removed = program.getProgramDiagnostics().find(({ code, text }) => code === 5108 && text.includes("target="));
      const error = removed ? `TS${removed.code}: ${removed.text}` : `Unsupported TypeScript target: ${target}`;
      if (!input.review || input.requireValidConfig) {
        throw new Error(`Invalid TypeScript config (${input.tsconfig}): ${error}`);
      }
      config = { ...config, error, diagnostics: [...config.diagnostics, error], configuredFiles: Object.freeze([]) };
    }
    const project = snapshot.getProject(program.id);
    if (project === undefined) throw new Error("TypeScript did not return the requested captured program.");
    const sources = fetchSources(api, program, files, bytes);
    verify(sources, resolver.options);
    const { messages, syntacticDiagnostics } = syntaxMessages(files, program.getSyntacticDiagnostics());
    const resolutionOf = resolver.bind(program, sources);
    const dependencyPathOf = (source: SourceFile): string | undefined => {
      const file = dependencies?.pathOf(source.fileName);
      return file !== undefined && program.getSourceFile(source.fileName) === source ? file : undefined;
    };
    const host: Ts7Host = {
      files, api, program, checker: project.checker, sources, resolutionOf, supportFailures, syntacticDiagnostics,
      options: resolver.options, configuredFiles: config.configuredFiles, resolveFrom: resolver.resolveFrom,
      syntaxFor: syntaxLookup(input, api, sources, bytes, dispose),
      diagnostics: [...config.diagnostics, ...messages], resolutionLimits: resolver.limits,
      resolutionLimitsFor: resolver.limitsFor,
      isLibrary: (source) => libraries.has(source.fileName),
      dependencyPathOf, isDependency: (source) => dependencyPathOf(source) !== undefined,
      ...(config.error === undefined ? {} : { configError: config.error }),
      ...(config.baseUrl === undefined ? {} : { baseUrlCompatibility: "typescript-5.9" }),
    };
    return { host, close };
  } catch (error) {
    close();
    throw error;
  }
};

export const withTs7Host = <T>(input: Ts7HostInput, run: (host: Ts7Host) => T): T => {
  const lease = acquireTs7Host(input);
  try {
    return run(lease.host);
  } finally {
    lease.close();
  }
};
