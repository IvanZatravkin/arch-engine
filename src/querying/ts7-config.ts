/** Purpose: Preserve the declaring directory of captured config options, including removed baseUrl semantics. */
import path from "node:path";
import { createScanner, SyntaxKind } from "typescript7/ast";
import {
  JsxEmit, ModuleKind, ModuleResolutionKind, ScriptTarget, type API, type Diagnostic, type RawCompilerOptions,
} from "typescript7/sync";

import type { Ts7HostInput } from "./ts7-host";

type Paths = NonNullable<RawCompilerOptions["paths"]>;
interface PathOrigins {
  readonly baseUrl?: string;
  readonly pathsBasePath?: string;
  readonly pathOrder?: readonly string[];
}

const diagnosticText = (error: Diagnostic): string => `TS${error.code}: ${error.text}`;

const recordOf = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** Protocol objects need not preserve JSONC declaration order. Only keys break a pattern tie. */
const declaredOrder = (text: string, paths: Record<string, unknown>): string[] => {
  const scanner = createScanner(true, undefined, text);
  const order: string[] = [];
  for (let token = scanner.scan(); token !== SyntaxKind.EndOfFile; token = scanner.scan()) {
    if (token !== SyntaxKind.StringLiteral) continue;
    const key = scanner.getTokenValue();
    if (Object.hasOwn(paths, key) && scanner.lookAhead(() =>
      scanner.scan() === SyntaxKind.ColonToken && scanner.scan() === SyntaxKind.OpenBracketToken)) order.push(key);
  }
  return order;
};

/** TS7 has no effective baseUrl in normalized options. Resolve it at its own declaration, before merging. */
const pathOrigins = (api: API, bytes: ReadonlyMap<string, string>, configFile: string): PathOrigins => {
  const visited = new Map<string, PathOrigins>();
  const visit = (file: string): PathOrigins => {
    const previous = visited.get(file);
    if (previous !== undefined) return previous;
    visited.set(file, {});
    const config = recordOf(api.readConfigFile(file).config);
    const directory = path.dirname(file);
    const parents = Array.isArray(config.extends) ? config.extends : [config.extends];
    let result: PathOrigins = {};
    for (const parent of parents) {
      if (typeof parent !== "string" || (!parent.startsWith(".") && !path.isAbsolute(parent))) continue;
      const base = path.resolve(directory, parent);
      const parentFile = [base, `${base}.json`, path.join(base, "tsconfig.json")].find((name) => bytes.has(name));
      if (parentFile !== undefined) result = { ...result, ...visit(parentFile) };
    }
    const { paths, baseUrl } = recordOf(config.compilerOptions);
    if (typeof baseUrl === "string") result = { ...result, baseUrl: path.resolve(directory, baseUrl) };
    if (paths !== undefined) {
      result = { ...result, pathsBasePath: directory, pathOrder: declaredOrder(bytes.get(file)!, recordOf(paths)) };
    }
    visited.set(file, result);
    return result;
  };
  return visit(configFile);
};

const absolutePaths = (paths: Paths, base: string, order: readonly string[] = []): Paths => {
  const keys = new Set([...order, ...Object.keys(paths)]);
  return Object.fromEntries([...keys].filter((name) => Object.hasOwn(paths, name)).map((name) => [
    name, paths[name]!.map((target) => path.resolve(base, target)),
  ]));
};

const defaultResolution = (module: ModuleKind | undefined): ModuleResolutionKind => {
  if (module === ModuleKind.NodeNext) return ModuleResolutionKind.NodeNext;
  if (module === ModuleKind.Node16 || module === ModuleKind.Node18 || module === ModuleKind.Node20) {
    return ModuleResolutionKind.Node16;
  }
  return ModuleResolutionKind.Bundler;
};

export const capturedCompilerOptions = (
  api: API, input: Ts7HostInput, bytes: ReadonlyMap<string, string>,
) => {
  const { files, tsconfig, review } = input;
  const configFile = tsconfig === undefined ? undefined : path.resolve(files.root, tsconfig);
  if (configFile !== undefined) {
    if (!tsconfig?.trim()) throw new Error("TypeScript config path must be non-empty.");
    if (files.relative(configFile) === undefined) throw new Error(`TypeScript config path escapes the snapshot root: ${tsconfig}`);
    if (!bytes.has(configFile)) throw new Error(`TypeScript config is unavailable in snapshot: ${tsconfig}`);
  }
  const syntax = configFile === undefined ? undefined : api.readConfigFile(configFile).error;
  const error = syntax === undefined ? undefined : diagnosticText(syntax);
  if (!review && error !== undefined) throw new Error(`Invalid TypeScript config (${tsconfig}): ${error}`);
  const parsed = configFile === undefined || error !== undefined ? undefined : api.parseConfigFile(configFile);
  const origins: PathOrigins = configFile === undefined || error !== undefined ? {} : pathOrigins(api, bytes, configFile);
  const overrides = input.compilerOptions as (RawCompilerOptions & PathOrigins & { configFile?: unknown }) | undefined;
  const { pathsBasePath, ...portable } = overrides ?? {};
  delete portable.configFile;
  const options: RawCompilerOptions = {
    ...(review ? { target: ScriptTarget.ESNext, module: ModuleKind.ESNext, jsx: JsxEmit.Preserve, strict: true } : {}),
    ...parsed?.options, ...portable, configFilePath: configFile,
    ...(review ? { allowJs: true, skipLibCheck: true } : {}),
    noEmit: true,
  };
  const baseUrl = overrides?.baseUrl === undefined ? origins.baseUrl : path.resolve(files.root, overrides.baseUrl);
  if (options.paths !== undefined) {
    const pathDirectory = pathsBasePath ?? (overrides?.paths ? files.root : origins.pathsBasePath);
    options.paths = absolutePaths(options.paths, baseUrl ?? path.resolve(files.root, pathDirectory ?? "."),
      overrides?.paths ? undefined : origins.pathOrder);
  }
  delete options.baseUrl;
  delete options.plugins;
  options.moduleResolution ??= defaultResolution(options.module);
  const diagnostics = parsed?.errors?.filter(({ code, text }) =>
    code !== 18003 && !(baseUrl !== undefined && code === 5102 && text.includes("baseUrl")),
  ).map(diagnosticText) ?? [];
  if (error !== undefined) diagnostics.unshift(error);
  // Config membership is independent of the review roots and the compiler's transitive closure.
  const configuredFiles: string[] = [];
  if (!diagnostics.length) {
    for (const file of parsed?.fileNames ?? []) {
      const relative = files.relative(file);
      if (relative !== undefined && bytes.has(file)) configuredFiles.push(relative);
    }
  }
  return { options, baseUrl, diagnostics, error, configuredFiles: Object.freeze(configuredFiles) };
};

/** A package's source mapping belongs to its own config. Conditions and module mode belong to the caller. */
export const memberOptions = (
  api: API, bytes: ReadonlyMap<string, string>, directory: string, caller: RawCompilerOptions,
): RawCompilerOptions | undefined => {
  const configFilePath = ["tsconfig.json", "jsconfig.json"].map((file) => path.join(directory, file))
    .find((file) => bytes.has(file));
  if (configFilePath === undefined) return caller;
  if (api.readConfigFile(configFilePath).error !== undefined) return undefined;
  const { errors, options } = api.parseConfigFile(configFilePath);
  if (errors?.some(({ code, text }) => code !== 18003 && !(code === 5102 && text.includes("baseUrl")))) return undefined;
  return {
    ...caller, configFilePath, rootDir: options.rootDir, outDir: options.outDir,
    declarationDir: options.declarationDir ?? caller.declarationDir,
  };
};
