/** Purpose: Parse captured TypeScript configuration and scope snapshot hosts without disk access. */
import path from "node:path";

import { ts, type CompilerOptions } from "ts-morph";

import { globRegex } from "../core/source-globs";
import type { SnapshotFileSystem } from "../snapshot";
import { moduleResolutionHost } from "./source-resolution";

export interface QueryProjectOptions {
  readonly compilerOptions: CompilerOptions;
  readonly diagnostics: readonly string[];
}

export interface CapturedConfigRead {
  readonly config: Record<string, unknown>;
  readonly configPath: string;
  readonly error?: string;
}

export const NO_INPUTS_DIAGNOSTIC_CODE = 18003;

const declarationFilePattern = /\.d\.[cm]?ts$/iu;

const reviewBaseDefaults: CompilerOptions = {
  jsx: ts.JsxEmit.Preserve,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  target: ts.ScriptTarget.ESNext,
};

const reviewForcedOptions: CompilerOptions = {
  allowJs: true,
  noEmit: true,
  skipLibCheck: true,
};

const diagnosticText = (diagnostic: ts.Diagnostic): string => {
  const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
  return diagnostic.code > 0 ? `TS${diagnostic.code}: ${message}` : message;
};

const normalizeRelative = (value: string): string =>
  path.posix.normalize(value.replace(/\\/gu, "/")).replace(/^\.\//u, "").replace(/\/+$/u, "");

const hasGlobTokens = (pattern: string): boolean => /[*?{]/u.test(pattern);

const compileExcludeMatcher = (patterns: readonly string[]): ((relativePath: string) => boolean) => {
  const normalized = patterns.map(normalizeRelative).filter((entry) => entry.length > 0 && entry !== ".");
  const matchers = normalized.map((entry) =>
    hasGlobTokens(entry)
      ? { kind: "glob" as const, regex: globRegex(entry) }
      : { kind: "prefix" as const, prefix: entry },
  );
  return (relativePath: string): boolean => {
    const clean = normalizeRelative(relativePath);
    if (clean === "." || clean === "") return false;
    return matchers.some((matcher) =>
      matcher.kind === "glob"
        ? matcher.regex.test(clean)
        : clean === matcher.prefix || clean.startsWith(`${matcher.prefix}/`),
    );
  };
};

export const isDeclarationFile = (filePath: string): boolean =>
  declarationFilePattern.test(filePath);

export const isExcludedPath = (relativePath: string, excludePaths: readonly string[]): boolean =>
  excludePaths.length > 0 && compileExcludeMatcher(excludePaths)(relativePath);

export const detectCapturedConfig = (files: SnapshotFileSystem): string | undefined => {
  for (const candidate of ["tsconfig.json", "jsconfig.json"]) {
    if (files.fileExists(files.absolute(candidate))) return candidate;
  }
  return undefined;
};

/** Hide excluded paths from both directory enumeration and compiler host lookups. */
export const scopeSnapshotFileSystem = (
  files: SnapshotFileSystem,
  excludePaths?: readonly string[],
): SnapshotFileSystem => {
  if (excludePaths === undefined || excludePaths.length === 0) return files;
  const isExcluded = compileExcludeMatcher(excludePaths);
  const isHidden = (absolutePath: string): boolean => {
    const relative = files.relative(absolutePath);
    return relative !== undefined && isExcluded(relative);
  };
  return new Proxy(files, {
    get(target, property) {
      if (property === "fileExists") return (file: string) => !isHidden(file) && target.fileExists(file);
      if (property === "readFile") return (file: string) => (isHidden(file) ? undefined : target.readFile(file));
      if (property === "text") return (relative: string) => (isExcluded(relative) ? undefined : target.text(relative));
      if (property === "listFiles") return () => target.listFiles().filter((file) => !isExcluded(file));
      if (property === "directoryExists") {
        return (directory: string) => !isHidden(directory) && target.directoryExists(directory);
      }
      if (property === "exists") return (entry: string) => !isHidden(entry) && target.exists(entry);
      if (property === "readDirectory") {
        return (directory: string) => {
          const base = target.relative(directory);
          if (base === undefined || isExcluded(base)) return [];
          return target.readDirectory(directory).filter(({ name }) =>
            !isExcluded(base === "" ? name : `${base}/${name}`),
          );
        };
      }
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
};

/** Validate and read one captured TypeScript/JavaScript config file without touching disk. */
export const readCapturedConfig = (
  files: SnapshotFileSystem,
  tsconfigFilePath: string,
  host: ts.ModuleResolutionHost = moduleResolutionHost(files),
): CapturedConfigRead => {
  if (tsconfigFilePath.trim().length === 0) {
    throw new Error("TypeScript config path must be non-empty.");
  }
  const configPath = path.resolve(files.root, tsconfigFilePath);
  if (files.relative(configPath) === undefined) {
    throw new Error(`TypeScript config path escapes the snapshot root: ${tsconfigFilePath}`);
  }
  if (!files.fileExists(configPath)) {
    throw new Error(`TypeScript config is unavailable in snapshot: ${tsconfigFilePath}`);
  }
  const read = ts.readConfigFile(configPath, host.readFile);
  return {
    config: (read.config ?? {}) as Record<string, unknown>,
    configPath,
    ...(read.error === undefined ? {} : { error: diagnosticText(read.error) }),
  };
};

/** Config extends, relative paths, and file discovery all resolve against this captured root. */
export const queryProjectOptions = (
  files: SnapshotFileSystem,
  tsconfigFilePath?: string,
  compilerOptions: CompilerOptions = {},
  review = false,
): QueryProjectOptions => {
  const host = moduleResolutionHost(files);
  const read = tsconfigFilePath === undefined ? undefined : readCapturedConfig(files, tsconfigFilePath, host);
  if (!review && read?.error !== undefined) {
    throw new Error(`Invalid TypeScript config (${tsconfigFilePath}): ${read.error}`);
  }
  const parsed = read === undefined
    ? undefined
    : ts.parseJsonConfigFileContent(
        read.config,
        {
          ...host,
          readDirectory: (rootDir, extensions, _excludes, _includes, depth) => {
            const resolvedRoot = path.resolve(files.root, rootDir);
            const prefix = resolvedRoot.endsWith(path.sep) ? resolvedRoot : `${resolvedRoot}${path.sep}`;
            return files.listFiles()
              .map((file) => files.absolute(file))
              .filter((file) => files.fileExists(file))
              .filter((file) => file.startsWith(prefix) || file === resolvedRoot)
              .filter((file) => extensions === undefined || extensions.some((extension) => file.endsWith(extension)))
              .filter((file) => depth === undefined || path.relative(resolvedRoot, file).split(path.sep).length <= depth + 1);
          },
          useCaseSensitiveFileNames: true,
        },
        path.dirname(read.configPath),
        undefined,
        read.configPath,
      );

  return {
    compilerOptions: {
      ...(review ? reviewBaseDefaults : {}),
      ...parsed?.options,
      ...compilerOptions,
      pathsBasePath: compilerOptions.pathsBasePath ?? parsed?.options.pathsBasePath ?? files.root,
      ...(review ? reviewForcedOptions : {}),
    },
    diagnostics: [
      ...(read?.error === undefined ? [] : [read.error]),
      ...(parsed?.errors.filter(({ code }) => code !== NO_INPUTS_DIAGNOSTIC_CODE).map(diagnosticText) ?? []),
    ],
  };
};
