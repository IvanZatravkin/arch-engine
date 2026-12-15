/** Purpose: Capture the revision or directory a command names and open the engine over it, with the providers its sources need. */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { openEngine, rust, rustParserWasmPath, typescript, unavailable, wgsl, yaml, type Engine, type EngineProvider, type EngineProviderName } from "../engine";
import { isProviderInput } from "../engine/provider";
import type { RustParser } from "../rust";
import { createNagaOnlyWgslParser } from "../wgsl";
import { assertCacheDirectoryOutsideRoots, captureCpuProfile, captureDirectory, captureGit, captureGitHistory, defaultCapture, withCapturedEvidence, type Snapshot } from "../snapshot";

import { UsageError, type Flags } from "./args";

export const INPUT_FLAGS = ["--rev", "--repo", "--dir", "--tsconfig", "--cache-dir"] as const;

export const EVIDENCE_FLAGS = ["--history-base", "--profile", "--source-root", "--runtime-manifest"] as const;

const capture = (flags: Flags): Snapshot => {
  const extra = { capture: (filePath: string) => defaultCapture(filePath) ||
    (["rust", "wgsl", "python", "go", "yaml"] as const).some((name) => isProviderInput(name, filePath)) ||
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

const loadGoProvider = async (): Promise<EngineProvider | undefined> => {
  try {
    const { Language, Parser } = await import("web-tree-sitter");
    await Parser.init();
    const wasm = fs.readFileSync(require.resolve("tree-sitter-go/tree-sitter-go.wasm"));
    const tags = fs.readFileSync(require.resolve("tree-sitter-go/queries/tags.scm"), "utf8");
    const parser = new Parser();
    parser.setLanguage(await Language.load(wasm));
    const digest = (input: string | Buffer): string => createHash("sha256").update(input).digest("hex");
    const { createGoParser, go } = await import("../go");
    return go({ parser: createGoParser(parser, tags), parserKey: `tree-sitter-go:${digest(wasm)}:${digest(tags)}` });
  } catch {
    return undefined;
  }
};

const loadPythonProvider = async (): Promise<EngineProvider | undefined> => {
  try {
    const { Language, Parser } = await import("web-tree-sitter");
    await Parser.init();
    const wasm = fs.readFileSync(require.resolve("tree-sitter-python/tree-sitter-python.wasm"));
    const tags = fs.readFileSync(require.resolve("tree-sitter-python/queries/tags.scm"), "utf8");
    const parser = new Parser();
    parser.setLanguage(await Language.load(wasm));
    const digest = (input: string | Buffer): string => createHash("sha256").update(input).digest("hex");
    const { createPythonParser, python } = await import("../python");
    return python({ parser: createPythonParser(parser, tags), parserKey: `tree-sitter-python:${digest(wasm)}:${digest(tags)}` });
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

/** The providers the snapshot has sources for; one that cannot start stays in the list as `unavailable`, so queries over its files say not-collected. */
const providersFor = async (snapshot: Snapshot, tsconfig: string): Promise<EngineProvider[]> => {
  const providers: EngineProvider[] = [];
  const paths = [...Object.keys(snapshot.files), ...snapshot.uncaptured.map((entry) => entry.path)];
  if (paths.some((filePath) => isProviderInput("typescript", filePath))) {
    providers.push(snapshot.files[tsconfig] !== undefined ? typescript({ tsconfig })
      : unavailable("typescript", `TypeScript files exist but ${tsconfig} was not captured; pass --tsconfig`));
  }
  if (paths.some((filePath) => isProviderInput("rust", filePath))) {
    const loaded = await loadRustParser();
    providers.push(loaded !== undefined ? rust({ parser: loaded.parser, parserKey: loaded.parserKey })
      : unavailable("rust", "Rust files exist but web-tree-sitter could not load the bundled Rust grammar"));
  }
  for (const name of ["wgsl", "python", "go", "yaml"] as const satisfies readonly EngineProviderName[]) {
    if (paths.some((filePath) => isProviderInput(name, filePath))) {
      if (name === "yaml") providers.push(yaml());
      else if (name === "go") {
        providers.push(await loadGoProvider() ?? unavailable(name, "Go files exist but web-tree-sitter and tree-sitter-go are not installed"));
      } else if (name === "wgsl") {
        providers.push(await loadWgslProvider() ?? unavailable(name, "WGSL files exist but the bundled Naga IR parser could not load"));
      } else if (name === "python") {
        providers.push(await loadPythonProvider() ?? unavailable(name, "Python files exist but web-tree-sitter and tree-sitter-python are not installed"));
      } else providers.push(unavailable(name, `${name} files exist but this CLI has no configured provider for them`));
    }
  }
  return providers;
};

export const openInput = async (flags: Flags): Promise<{ readonly snapshot: Snapshot; readonly engine: Engine }> => {
  const cacheDir = flags.values.get("--cache-dir");
  let cacheOptions: { readonly cacheDirectory: string; readonly cacheRepositoryRoot: string } | undefined;
  if (cacheDir !== undefined) {
    const gitSource = flags.values.has("--rev") || flags.values.has("--runtime-manifest");
    const analysedRoot = path.resolve(gitSource ? (flags.values.get("--repo") ?? ".") : (flags.values.get("--dir") ?? "."));
    let cacheRepositoryRoot = analysedRoot;
    try {
      cacheRepositoryRoot = execFileSync("git", ["-C", analysedRoot, "rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
    } catch {
      // A directory snapshot outside Git uses its requested root.
    }
    cacheOptions = { cacheDirectory: assertCacheDirectoryOutsideRoots(cacheDir, [cacheRepositoryRoot]), cacheRepositoryRoot };
  }
  const snapshot = capture(flags);
  const providers = await providersFor(snapshot, flags.values.get("--tsconfig") ?? "tsconfig.json");
  if (providers.length === 0 && snapshot.evidence === undefined) throw new UsageError("No supported source files were found in this input.");
  return { engine: openEngine(snapshot, {
    ...cacheOptions,
    providers,
  }), snapshot };
};
