/** Purpose: Capture the revision or directory a command names and open the engine over it, with the providers its sources need. */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { globRegex, isExcludedDirectory } from "../core/source-globs";
import { openEngine, rust, rustParserWasmPath, typescript, unavailable, wgsl, yaml, type Engine, type EngineProvider, type EngineProviderName, type Step } from "../engine";
import { filesStepFilter } from "../engine/capture-limits";
import { ProviderUnavailable } from "../engine/open";
import { excluded, isProviderInput, providerGlobs } from "../engine/provider";
import { LANGUAGE_REGISTRY, type LanguageEntry } from "../languages";
import type { RustParser } from "../rust";
import { createTreeSitterProvider, getTreeSitterTable, grammarWasmPath, loadTreeSitterLanguage } from "../tree-sitter";
import { createNagaOnlyWgslParser } from "../wgsl";
import { assertCacheDirectoryOutsideRoots, captureCpuProfile, captureDirectory, captureGit, captureGitHistory, defaultCapture, withCapturedEvidence, type Snapshot } from "../snapshot";
import { runGitCapture } from "../snapshot/git";

import { UsageError, type Flags } from "./args";

export const INPUT_FLAGS = ["--rev", "--repo", "--dir", "--tsconfig", "--cache-dir"] as const;

export const EVIDENCE_FLAGS = ["--history-base", "--profile", "--source-root", "--runtime-manifest"] as const;

const isRegisteredSource = (filePath: string): boolean =>
  LANGUAGE_REGISTRY.some((entry) => isProviderInput(entry.id, filePath));

const capture = (flags: Flags): Snapshot => {
  const extra = { capture: (filePath: string) => defaultCapture(filePath) || isRegisteredSource(filePath) ||
    filePath === "Cargo.toml" || filePath.endsWith("/Cargo.toml") ||
    filePath === "wesl.toml" || filePath.endsWith("/wesl.toml") };
  const rev = flags.values.get("--rev");
  const repo = flags.values.get("--repo") ?? ".";
  const base = flags.values.get("--history-base");
  const profilePath = flags.values.get("--profile");
  const manifest = flags.values.get("--runtime-manifest");
  const sourceRoot = flags.values.get("--source-root");
  if (sourceRoot !== undefined && (profilePath === undefined || !sourceRoot.trim())) {
    throw new UsageError("--source-root needs a directory path and requires --profile.");
  }
  if (profilePath !== undefined && manifest !== undefined) throw new UsageError("Use --profile or --runtime-manifest.");
  if ((base !== undefined || profilePath !== undefined) && !rev?.trim()) throw new UsageError("--history-base and --profile require --rev.");
  if (manifest !== undefined && flags.values.has("--dir")) throw new UsageError("--runtime-manifest requires pinned Git source.");
  const specified = rev === undefined ? undefined : captureGit(repo, rev, extra);
  const manifestProfile = manifest === undefined ? undefined : captureCpuProfile({ manifest, revision: specified?.revision });
  if (specified !== undefined || manifestProfile !== undefined) {
    const snapshot = specified ?? captureGit(repo, manifestProfile!.revision, extra);
    const history = base === undefined ? undefined : captureGitHistory(repo, base, snapshot.revision!);
    const profile = profilePath === undefined ? manifestProfile : captureCpuProfile({
      profile: profilePath, revision: snapshot.revision!, sourceRoot: sourceRoot ?? fs.realpathSync(repo),
    });
    return history === undefined && profile === undefined ? snapshot : withCapturedEvidence(snapshot, { history, profile });
  }
  const dir = flags.values.get("--dir") ?? ".";
  return captureDirectory(dir, path.basename(path.resolve(dir)), extra);
};

const loadRustParser = async (): Promise<{ readonly parser: RustParser; readonly parserKey: string } | undefined> => {
  try {
    const { Language, Parser } = await import("web-tree-sitter");
    await Parser.init();
    const wasm = fs.readFileSync(rustParserWasmPath());
    const parser = new Parser();
    parser.setLanguage(await Language.load(wasm));
    return { parser, parserKey: `tree-sitter-rust:${createHash("sha256").update(wasm).digest("hex")}` };
  } catch {
    return undefined;
  }
};

const loadWgslProvider = async (): Promise<EngineProvider | undefined> => {
  try {
    const wasm = fs.readFileSync(require.resolve("../wgsl/naga_bridge.wasm"));
    const parserKey = `naga-ir-30.0.2:${createHash("sha256").update(wasm).digest("hex")}`;
    return wgsl({ parser: createNagaOnlyWgslParser(wasm, parserKey) });
  } catch {
    return undefined;
  }
};

const loadTreeSitterProvider = async (entry: LanguageEntry): Promise<EngineProvider> => {
  const row = getTreeSitterTable(entry.id);
  if (row === undefined) {
    return unavailable(entry.id, `${entry.displayName} files exist but no tree-sitter query table is registered`);
  }
  try {
    const { Language } = await import("web-tree-sitter");
    const runtime = await loadTreeSitterLanguage(row, {
      loadLanguage: (wasmPath) => Language.load(fs.readFileSync(wasmPath)),
      wasmPath: grammarWasmPath(entry.id),
    });
    return createTreeSitterProvider(row, { runtime });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return unavailable(entry.id, error instanceof ProviderUnavailable ? message : `${entry.displayName} files exist but ${message}`);
  }
};

const loadLanguageProvider = async (entry: LanguageEntry, snapshot: Snapshot, tsconfig: string): Promise<EngineProvider> => {
  switch (entry.collector) {
    case "typescript":
      return snapshot.files[tsconfig] !== undefined
        ? typescript({ tsconfig })
        : unavailable("typescript", `TypeScript files exist but ${tsconfig} was not captured; pass --tsconfig`);
    case "rust": {
      const loaded = await loadRustParser();
      return loaded !== undefined
        ? rust({ parser: loaded.parser, parserKey: loaded.parserKey })
        : unavailable("rust", "Rust files exist but web-tree-sitter could not load the bundled Rust grammar");
    }
    case "wgsl":
      return (await loadWgslProvider()) ??
        unavailable("wgsl", "WGSL files exist but the bundled Naga IR parser could not load");
    case "yaml":
      return yaml();
    case "tree-sitter":
      return loadTreeSitterProvider(entry);
    case "none":
      return unavailable(entry.id, `${entry.displayName} files exist but no grammar is installed`);
  }
};

const ALL_PROVIDERS: readonly EngineProviderName[] = LANGUAGE_REGISTRY.map(({ id }) => id);

const providerExtensions = (name: EngineProviderName): readonly string[] =>
  providerGlobs[name].flatMap((glob) => {
    const brace = /\.(\{[a-z\d,]+\})$/iu.exec(glob);
    if (brace !== null) return brace[1]!.slice(1, -1).split(",");
    const plain = /\.([a-z\d]+)$/iu.exec(glob);
    return plain === null ? [] : [plain[1]!];
  });

const expandBraceOnce = (pattern: string): readonly string[] => {
  const open = pattern.indexOf("{");
  const close = open < 0 ? -1 : pattern.indexOf("}", open);
  if (open < 0 || close < 0) return [pattern];
  const prefix = pattern.slice(0, open);
  const suffix = pattern.slice(close + 1);
  return pattern.slice(open + 1, close).split(",").map((choice) => `${prefix}${choice}${suffix}`);
};

const expandBraces = (pattern: string): readonly string[] => {
  let results = [pattern];
  for (let pass = 0; pass < 4 && results.some((item) => item.includes("{")); pass += 1) {
    results = results.flatMap(expandBraceOnce).slice(0, 32);
  }
  return results;
};

const globMatchesProviderExtension = (name: EngineProviderName, glob: string): boolean =>
  expandBraces(glob).some((expanded) => {
    const match = /\.([a-z\d]+)$/iu.exec(expanded);
    return match !== null && isProviderInput(name, `__probe__.${match[1]}`);
  });

const uncapturedDirectoryMatchesGlob = (dir: string, name: EngineProviderName, glob: string): boolean => {
  const pattern = globRegex(glob);
  const candidates: string[] = [];
  for (const ext of providerExtensions(name)) {
    candidates.push(`${dir}/__probe__.${ext}`, `${dir}/__probe__/__probe__.${ext}`);
    for (const expanded of expandBraces(glob)) {
      const replaceWildcards = (value: string): string => value
        .replace(/\/\*\*$/u, `/__probe__.${ext}`)
        .replace(/\/\*$/u, `/__probe__.${ext}`)
        .replace(/^\*\*$/u, `__probe__.${ext}`)
        .replace(/\*\*/gu, "__probe__")
        .replace(/\*/gu, "__probe__")
        .replace(/\?/gu, "x");
      const probed = replaceWildcards(expanded);
      candidates.push(probed, `${probed}.${ext}`);
      if (expanded.startsWith("**/")) {
        const inner = replaceWildcards(expanded.slice(3));
        candidates.push(`${dir}/${inner}`, `${dir}/${inner}.${ext}`);
      }
    }
  }
  return candidates.some((candidate) =>
    (candidate === dir || candidate.startsWith(`${dir}/`)) &&
    pattern.test(candidate) &&
    isProviderInput(name, candidate));
};

const neededProviders = (snapshot: Snapshot, paths: readonly string[], steps?: readonly Step[]): ReadonlySet<EngineProviderName> | undefined => {
  if (steps === undefined || steps.some(([name]) => name === "repositoryFiles")) return undefined;
  const detected = new Set(ALL_PROVIDERS.filter((name) => paths.some((filePath) => isProviderInput(name, filePath))));
  const providerStep = steps.find((step): step is readonly ["provider", string] => step[0] === "provider");
  if (providerStep !== undefined && ALL_PROVIDERS.includes(providerStep[1] as EngineProviderName)) {
    const chosen = providerStep[1] as EngineProviderName;
    if (detected.has(chosen)) return new Set([chosen]);
  }
  const hasRust = detected.has("rust");
  const first = steps[0];
  if (first === undefined) return undefined;
  if ((first[0] === "packages" && first[1]?.kind === "crate") || (first[0] === "extensions" && first[1]?.kind === "cargo-lint")) {
    return hasRust ? new Set(["rust"]) : undefined;
  }
  if (first[0] === "files") {
    const filter = filesStepFilter(first);
    if (filter.crate !== undefined) return hasRust ? new Set(["rust"]) : undefined;
    if (filter.globs !== undefined) {
      const patterns = filter.globs.map(globRegex);
      const matched = new Set<EngineProviderName>();
      for (const name of detected) {
        if (paths.some((filePath) => isProviderInput(name, filePath) && patterns.some((pattern) => pattern.test(filePath)))) {
          matched.add(name);
        } else if (filter.globs.some((glob) => globMatchesProviderExtension(name, glob))) {
          matched.add(name);
        } else if (snapshot.uncaptured.some((entry) => entry.kind === "directory" && entry.reason !== "dependency-or-vcs-directory" &&
          !isExcludedDirectory(entry.path, excluded) && filter.globs!.some((glob) =>
            uncapturedDirectoryMatchesGlob(entry.path, name, glob)))) {
          matched.add(name);
        }
      }
      if (matched.size > 0) return matched;
    }
  }
  return undefined;
};

/** The providers the snapshot has sources for; one that cannot start stays in the list as `unavailable`, so queries over its files say not-collected. */
export const providersFor = async (snapshot: Snapshot, tsconfig: string, steps?: readonly Step[]): Promise<EngineProvider[]> => {
  const providers: EngineProvider[] = [];
  const paths = [...Object.keys(snapshot.files), ...snapshot.uncaptured.map((entry) => entry.path)];
  const needed = neededProviders(snapshot, paths, steps);
  const want = (name: EngineProviderName): boolean => needed === undefined || needed.has(name);
  for (const entry of LANGUAGE_REGISTRY) {
    if (want(entry.id) && paths.some((filePath) => isProviderInput(entry.id, filePath))) {
      providers.push(await loadLanguageProvider(entry, snapshot, tsconfig));
    }
  }
  return providers;
};

export const openInput = async (flags: Flags, steps?: readonly Step[]): Promise<{ readonly snapshot: Snapshot; readonly engine: Engine }> => {
  const cacheDir = flags.values.get("--cache-dir");
  let cacheOptions: { readonly cacheDirectory: string; readonly cacheRepositoryRoot: string } | undefined;
  if (cacheDir !== undefined) {
    const gitSource = flags.values.has("--rev") || flags.values.has("--runtime-manifest");
    const analysedRoot = path.resolve(gitSource ? (flags.values.get("--repo") ?? ".") : (flags.values.get("--dir") ?? "."));
    let cacheRepositoryRoot = analysedRoot;
    try {
      cacheRepositoryRoot = runGitCapture(analysedRoot, ["rev-parse", "--show-toplevel"]).toString("utf8").trim();
    } catch {
      // A directory snapshot outside Git uses its requested root.
    }
    cacheOptions = { cacheDirectory: assertCacheDirectoryOutsideRoots(cacheDir, [cacheRepositoryRoot]), cacheRepositoryRoot };
  }
  const snapshot = capture(flags);
  const providers = await providersFor(snapshot, flags.values.get("--tsconfig") ?? "tsconfig.json", steps);
  if (providers.length === 0 && snapshot.evidence === undefined) throw new UsageError("No supported source files were found in this input.");
  return { engine: openEngine(snapshot, {
    ...cacheOptions,
    providers,
  }), snapshot };
};
