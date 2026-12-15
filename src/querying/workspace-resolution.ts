/** Purpose: Unify captured compiler and site resolution with workspace packages and alignment limits. */
import path from "node:path";

import { ts, type CompilerOptions, type Project, type ResolutionHost } from "ts-morph";

import type { Limit } from "../engine/schema";
import type { SnapshotFileSystem } from "../snapshot";
import { collectResolutionEntries } from "./workspace-resolution-entries";

export interface UncapturedLimitEntry { readonly path: string; readonly kind: "file" | "directory" | "symlink"; }
export interface WorkspaceMembershipRecord {
  readonly members: ReadonlyMap<string, string | readonly string[]> | Readonly<Record<string, string | readonly string[]>>;
  readonly ambiguous?: ReadonlySet<string> | ReadonlyMap<string, readonly string[]> | readonly string[] | Readonly<Record<string, readonly string[]>>;
  readonly inputErrors?: readonly unknown[];
}
export type WorkspaceMembershipInput = ReadonlyMap<string, readonly string[]> | ReadonlyMap<string, string> | WorkspaceMembershipRecord;
export type ResolverLimitsInput =
  | Limit[] | readonly UncapturedLimitEntry[] | ((limit: Limit) => void)
  | { readonly omitted?: readonly UncapturedLimitEntry[]; readonly limits?: Limit[]; readonly onLimit?: (limit: Limit) => void };
export interface ResolveSpecifierOptions {
  readonly specifier: string | ts.StringLiteralLike | undefined;
  readonly importer: ts.SourceFile | string;
  readonly mode?: ts.ResolutionMode;
  readonly usage?: ts.StringLiteralLike;
  readonly redirectedReference?: ts.ResolvedProjectReference;
  readonly compilerOptions?: CompilerOptions;
}
export interface CapturedResolver {
  readonly resolveSpecifier: {
    (options: ResolveSpecifierOptions): ts.ResolvedModule | undefined | null;
    (specifier: string | ts.StringLiteralLike | undefined, importer: ts.SourceFile | string, modeOrUsage?: ts.ResolutionMode | ts.StringLiteralLike, redirectedReference?: ts.ResolvedProjectReference): ts.ResolvedModule | undefined | null;
  };
  readonly alignmentLimits: readonly Limit[];
  readonly resolutionHost: ResolutionHost;
}
const optionsCacheByHost = new WeakMap<ts.ModuleResolutionHost, Map<string, CompilerOptions | null>>();
const hasOwn = (record: object, key: string): boolean => Object.prototype.hasOwnProperty.call(record, key);
export const withoutResourceQuery = (specifier: string): string => specifier.startsWith("#") ? specifier : specifier.split(/[?#]/u)[0] ?? "";
export const packageNameOf = (specifier: string): string => {
  const segments = specifier.split(/[/?#]/u);
  return specifier.startsWith("@") ? segments.slice(0, 2).join("/") : segments[0] ?? "";
};

/** Resolution host over any file system exposing the same reads; shared by snapshots and loaded Projects. */
export const resolutionHostOver = (
  system: { directoryExists(p: string): boolean; fileExists(p: string): boolean; readFile(p: string): string | undefined; realpath(p: string): string },
  rootDirectory: string,
): ts.ModuleResolutionHost => {
  const abs = (filePath: string) => path.resolve(rootDirectory, filePath);
  return {
    directoryExists: (p) => system.directoryExists(abs(p)), fileExists: (p) => system.fileExists(abs(p)),
    getCurrentDirectory: () => rootDirectory, readFile: (p) => system.readFile(abs(p))?.replace(/^\uFEFF/u, ""), realpath: (p) => system.realpath(abs(p)),
  };
};

/** The host a loaded Project reads through; replaces `ts.sys` for compiler queries about package manifests. */
export const projectResolutionHost = (project: Project): ts.ModuleResolutionHost => {
  const system = project.getFileSystem();
  return resolutionHostOver({
    directoryExists: (p) => system.directoryExistsSync(p), fileExists: (p) => system.fileExistsSync(p),
    readFile: (p) => system.fileExistsSync(p) ? system.readFileSync(p) : undefined, realpath: (p) => system.realpathSync(p),
  }, system.getCurrentDirectory());
};

const withOmittedFiles = (host: ts.ModuleResolutionHost, root: string, omitted: readonly UncapturedLimitEntry[]): ts.ModuleResolutionHost => {
  const hidden = new Set(omitted.filter(({ kind }) => kind === "file").map(({ path: p }) => path.resolve(root, p)));
  return hidden.size === 0 ? host : { ...host, fileExists: (p) => host.fileExists(p) || hidden.has(path.resolve(root, p)) };
};

const toRelativeFile = (root: string, filePath: string): string => {
  const normalized = filePath.replace(/\\/gu, "/");
  if (!path.isAbsolute(filePath)) return path.posix.normalize(normalized).replace(/^\.\//u, "");
  const relative = path.relative(root, path.resolve(root, filePath)).split(path.sep).join("/");
  return relative === ".." || relative.startsWith("../") || path.isAbsolute(relative) ? normalized : relative;
};

const isReadonlyMap = <V>(value: ReadonlyMap<string, V> | Readonly<Record<string, V>>): value is ReadonlyMap<string, V> => value instanceof Map;
const memberDirectoryOf = (membership: WorkspaceMembershipInput | undefined, name: string): string | null | undefined => {
  if (membership === undefined) return undefined;
  const single = (entry: string | readonly string[] | undefined): string | null | undefined =>
    entry === undefined ? undefined : typeof entry === "string" ? (entry.length > 0 ? entry : null) : (entry.length === 1 && entry[0]!.length > 0 ? entry[0]! : null);
  if (!("members" in membership)) return single(membership.get(name));
  const { ambiguous, members } = membership;
  const dup = ambiguous !== undefined && (ambiguous instanceof Set || ambiguous instanceof Map ? ambiguous.has(name) : Array.isArray(ambiguous) ? ambiguous.includes(name) : hasOwn(ambiguous, name));
  return dup ? null : single(isReadonlyMap(members) ? members.get(name) : hasOwn(members, name) ? members[name] : undefined);
};

const packageOptions = (packageRoot: string, callerOptions: CompilerOptions, host: ts.ModuleResolutionHost): CompilerOptions | undefined => {
  const configPath = ["tsconfig.json", "jsconfig.json"].map((name) => path.join(packageRoot, name)).find((file) => host.fileExists(file));
  if (configPath === undefined) return callerOptions;
  let cache = optionsCacheByHost.get(host);
  if (cache === undefined) { cache = new Map(); optionsCacheByHost.set(host, cache); }
  if (!cache.has(configPath)) {
    const config = ts.readConfigFile(configPath, (file) => host.readFile(file));
    if (config.error !== undefined || config.config === undefined) cache.set(configPath, null);
    else {
      const parseHost: ts.ParseConfigHost = {
        directoryExists: host.directoryExists ? (dir) => host.directoryExists!(dir) : () => false,
        fileExists: (file) => host.fileExists(file), getCurrentDirectory: () => host.getCurrentDirectory?.() ?? packageRoot,
        readDirectory: () => [], readFile: (file) => host.readFile(file), useCaseSensitiveFileNames: true,
      };
      const parsed = ts.parseJsonConfigFileContent(config.config, parseHost, packageRoot, {}, configPath);
      cache.set(configPath, parsed.errors.every(({ code }) => code === 18003) ? parsed.options : null);
    }
  }
  const parsed = cache.get(configPath);
  return parsed === null || parsed === undefined ? undefined : {
    ...callerOptions, configFilePath: parsed.configFilePath, outDir: parsed.outDir, rootDir: parsed.rootDir,
    declarationDir: parsed.declarationDir ?? callerOptions.declarationDir, moduleResolution: callerOptions.moduleResolution ?? parsed.moduleResolution,
  };
};

const readPackageManifest = (packageRoot: string, host: ts.ModuleResolutionHost): Record<string, unknown> | undefined | null => {
  const manifestPath = path.join(packageRoot, "package.json");
  const text = host.fileExists(manifestPath) ? host.readFile(manifestPath) : undefined;
  if (text === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined;
  } catch { return null; }
};

const isWithinDirectory = (directory: string, file: string): boolean => {
  const relative = path.relative(directory, file);
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};

/** A manifest entry under outDir or declarationDir names compiled output; its captured source sits under rootDir. */
const sourceEntryCandidates = (packageRoot: string, entry: string, options: CompilerOptions): readonly string[] => {
  const { declarationDir, outDir, rootDir } = options;
  const target = path.resolve(packageRoot, entry);
  const outputDir = [outDir, declarationDir].find((dir): dir is string => dir !== undefined && isWithinDirectory(dir, target));
  if (rootDir === undefined || outputDir === undefined) return [entry];
  const source = path.join(rootDir, path.relative(outputDir, target));
  return [`./${path.relative(packageRoot, source).split(path.sep).join("/")}`, entry];
};

/** Resolve a package only when captured workspace metadata identifies one unambiguous member. */
export const resolveWorkspacePackage = (
  specifier: string, callerOptions: CompilerOptions, host: ts.ModuleResolutionHost,
  mode: ts.ResolutionMode, membership: WorkspaceMembershipInput | undefined,
): ts.ResolvedModule | undefined | null => {
  if (/^[.#/]/u.test(specifier) || specifier.includes("?") || (specifier.startsWith("@") && !specifier.includes("/"))) return undefined;
  const packageName = packageNameOf(specifier);
  const memberDirectory = memberDirectoryOf(membership, packageName);
  if (memberDirectory === undefined || memberDirectory === null) return memberDirectory;
  const packageRoot = path.resolve(host.getCurrentDirectory?.() ?? "/", memberDirectory);
  const options = packageOptions(packageRoot, callerOptions, host);
  if (options === undefined) return null;
  const virtualFile = path.join(packageRoot, "__workspace_resolution__.ts");
  const resolveAtPackage = (target: string) => ts.resolveModuleName(target, virtualFile, options, host, undefined, undefined, mode).resolvedModule;
  const resolved = resolveAtPackage(specifier);
  if (resolved !== undefined) return resolved;
  const manifest = readPackageManifest(packageRoot, host);
  if (manifest === null || manifest?.exports !== undefined) return null;
  const entries = [manifest?.types, manifest?.typings, manifest?.module, manifest?.main]
    .filter((entry): entry is string => typeof entry === "string" && entry.length > 0)
    .map((entry) => (entry.startsWith(".") ? entry : `./${entry}`));
  const candidates = specifier === packageName
    ? [...entries.flatMap((entry) => sourceEntryCandidates(packageRoot, entry, options)), "./index"]
    : [`./${specifier.slice(packageName.length + 1)}`];
  return candidates.map(resolveAtPackage).find((hit) => hit !== undefined) ?? null;
};

/** The same compiler-first decision is shared by checker binding and syntax observations. */
export const resolveModuleWithWorkspace = (
  specifier: string, importer: string, options: CompilerOptions, host: ts.ModuleResolutionHost,
  mode: ts.ResolutionMode, membership?: WorkspaceMembershipInput, redirectedReference?: ts.ResolvedProjectReference,
): ts.ResolvedModule | undefined | null => {
  const resolve = (opts: CompilerOptions) => ts.resolveModuleName(specifier, importer, opts, host, undefined, redirectedReference, mode).resolvedModule;
  const direct = resolve(options);
  if (direct !== undefined) return direct;
  if (specifier.startsWith("#")) {
    const manifest = ts.findConfigFile(path.dirname(importer), (file) => host.fileExists(file), "package.json");
    const scoped = manifest === undefined ? undefined : packageOptions(path.dirname(manifest), options, host);
    return scoped === undefined ? undefined : resolve(scoped);
  }
  return resolveWorkspacePackage(specifier, options, host, mode, membership);
};

const resolveWithPolicy = (
  specifier: string, importer: string, options: CompilerOptions, host: ts.ModuleResolutionHost,
  mode: ts.ResolutionMode, membership?: WorkspaceMembershipInput, redirectedReference?: ts.ResolvedProjectReference,
): ts.ResolvedModule | undefined | null => {
  const literal = resolveModuleWithWorkspace(specifier, importer, options, host, mode, membership, redirectedReference);
  const plain = withoutResourceQuery(specifier);
  return literal === undefined && plain !== specifier
    ? ts.resolveModuleName(plain, importer, options, host, undefined, redirectedReference, mode).resolvedModule
    : literal;
};

/** Use the importing file's implied format when ts-morph's standalone source lacks it. */
export const resolutionModeForUsage = (
  importer: ts.SourceFile, usage: ts.StringLiteralLike, options: CompilerOptions, host: ts.ModuleResolutionHost,
): ts.ResolutionMode =>
  (usage.parent !== undefined ? ts.getModeForUsageLocation(importer, usage, options) : undefined) ??
  ts.getImpliedNodeFormatForFile(importer.fileName, undefined, host, options);

const createResolutionHost = (
  host: ts.ModuleResolutionHost & Partial<ResolutionHost>,
  membership: WorkspaceMembershipInput | undefined,
  onMismatch: (containingFile: string, names: readonly string[], detail: string) => void,
): ResolutionHost => ({
  ...host,
  resolveModuleNames(names, importer, reused, redirectedReference, options, source) {
    const abort = (reason: string) => {
      onMismatch(importer, names, `Aborted per-usage module mode association for "${importer}": ${reason}.`);
      return names.map(() => undefined);
    };
    const entries = source === undefined ? [] : collectResolutionEntries(source);
    if (source === undefined || Boolean(reused?.length) || names.length !== entries.length || !names.every((name, i) => name === entries[i]?.text)) {
      return abort(`expected ${entries.length} specifier(s), received ${names.length}${reused?.length ? ` with ${reused.length} reused` : ""}`);
    }
    if (host.resolveModuleNames !== undefined) {
      const delegated = host.resolveModuleNames(names, importer, reused, redirectedReference, options, source);
      return Array.isArray(delegated) && delegated.length === names.length ? delegated : abort(`host returned ${Array.isArray(delegated) ? delegated.length : 0} resolution(s) for ${names.length} specifier(s)`);
    }
    return names.map((name, index) => resolveWithPolicy(name, importer, options, host, resolutionModeForUsage(source, entries[index]!, options, host), membership, redirectedReference) ?? undefined);
  },
});

const isArrayInput = (value: Exclude<ResolverLimitsInput, (limit: Limit) => void>): value is Limit[] | readonly UncapturedLimitEntry[] => Array.isArray(value);
const isUncapturedArray = (entries: Limit[] | readonly UncapturedLimitEntry[]): entries is readonly UncapturedLimitEntry[] =>
  (entries as readonly (Limit | UncapturedLimitEntry)[]).some((entry) => typeof entry === "object" && entry !== null && "path" in entry && !("detail" in entry));
const unpackLimits = (limits: ResolverLimitsInput | undefined): { readonly omitted: readonly UncapturedLimitEntry[]; readonly emit: (limit: Limit) => void } => {
  if (limits === undefined) return { omitted: [], emit: () => {} };
  if (typeof limits === "function") return { omitted: [], emit: limits };
  if (isArrayInput(limits)) return isUncapturedArray(limits)
    ? { omitted: limits, emit: () => {} }
    : { omitted: [], emit: (limit) => { if (!Object.isFrozen(limits)) limits.push(limit); } };
  const { omitted = [], limits: sink, onLimit } = limits;
  return { omitted, emit: (limit) => { if (sink !== undefined && !Object.isFrozen(sink)) sink.push(limit); onLimit?.(limit); } };
};

/** Create a unified captured resolver exposing site resolution, compiler host, and alignment limits. */
export const createCapturedResolver = (
  project: Project, membership?: WorkspaceMembershipInput, limits?: ResolverLimitsInput,
): CapturedResolver => {
  const rootDirectory = project.getFileSystem().getCurrentDirectory();
  const { omitted, emit } = unpackLimits(limits);
  const host = withOmittedFiles(projectResolutionHost(project), rootDirectory, omitted);
  const alignmentLimits: Limit[] = [];
  const resolveOne = ({ compilerOptions, importer, mode, redirectedReference, specifier, usage }: ResolveSpecifierOptions) => {
    if (specifier === undefined) return null;
    const options = compilerOptions ?? project.getCompilerOptions();
    const importerPath = path.resolve(rootDirectory, typeof importer === "string" ? importer : importer.fileName);
    const importerSource = typeof importer === "string" ? project.getSourceFile(importerPath)?.compilerNode : importer;
    const targetUsage = usage ?? (typeof specifier === "string" ? undefined : specifier);
    const resolvedMode = mode ?? (targetUsage !== undefined && importerSource !== undefined
      ? resolutionModeForUsage(importerSource, targetUsage, options, host)
      : ts.getImpliedNodeFormatForFile(importerPath, undefined, host, options));
    return resolveWithPolicy(typeof specifier === "string" ? specifier : specifier.text, importerPath, options, host, resolvedMode, membership, redirectedReference);
  };
  const isOptions = (value: unknown): value is ResolveSpecifierOptions =>
    typeof value === "object" && value !== null && "importer" in value && !("kind" in value);
  const resolveSpecifier: CapturedResolver["resolveSpecifier"] = (
    first: ResolveSpecifierOptions | string | ts.StringLiteralLike | undefined, importer?: ts.SourceFile | string,
    modeOrUsage?: ts.ResolutionMode | ts.StringLiteralLike, redirectedReference?: ts.ResolvedProjectReference,
  ) => isOptions(first) ? resolveOne(first) : resolveOne({
    importer: importer!, redirectedReference, specifier: first,
    ...(typeof modeOrUsage === "number" ? { mode: modeOrUsage } : modeOrUsage !== undefined ? { usage: modeOrUsage } : {}),
  });
  const resolutionHost = createResolutionHost(host, membership, (containingFile, _names, detail) => {
    const limit: Limit = { detail, kind: "not-collected", location: { file: toRelativeFile(rootDirectory, containingFile) }, provider: "typescript" };
    alignmentLimits.push(limit);
    emit(limit);
  });
  return { alignmentLimits, resolutionHost, resolveSpecifier };
};

/** Attach the ts-morph-supported legacy hook without assigning modes to uncertain syntax positions. */
export const workspaceResolutionHost = (
  files: SnapshotFileSystem, host: ts.ModuleResolutionHost & Partial<ResolutionHost>,
  onAlignmentFailure: (importer: string, specifiers: readonly string[]) => void, membership?: WorkspaceMembershipInput,
): ResolutionHost =>
  createResolutionHost(withOmittedFiles(host, files.root, files.provenance.limits), membership, (importer, names) => {
    onAlignmentFailure(importer, names);
  });
