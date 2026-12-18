/** Purpose: Parse Cargo TOML manifests and resolve target paths from snapshot metadata. */
import path from "node:path";

import { loadTomlParser } from "../core/toml";
import type { SnapshotFileSystem } from "../snapshot";
import type { CargoLimitEntry, CargoManifestLike } from "./cargo-lints";

export type DependencyKind = "normal" | "dev" | "build";
export type RustCrateTargetKind = "lib" | "bin" | "test" | "example" | "bench";
export interface RustCrateTarget { readonly kind: RustCrateTargetKind; readonly path: string; }
export type Table = Record<string, unknown>;
export type Manifest = CargoManifestLike;

const TARGET_KINDS: readonly RustCrateTargetKind[] = ["lib", "bin", "test", "example", "bench"];
const TARGET_DIRS: Readonly<Record<Exclude<RustCrateTargetKind, "lib">, string>> = {
  bench: "benches", bin: "src/bin", example: "examples", test: "tests",
};

export const table = (value: unknown): value is Table =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const dirOf = (file: string): string => path.posix.dirname(file).replace(/^\.$/u, "");

export const join = (dir: string, rel: string): string => {
  const normalized = path.posix.normalize(dir ? `${dir}/${rel}` : rel).replace(/\/$/u, "");
  return normalized === "." ? "" : normalized;
};

/** Resolve declared `[lib]`, `[[bin]]`, `[[test]]`, `[[example]]`, and `[[bench]]` target files. */
export const crateTargets = (
  manifest: Manifest,
  dir: string,
  pkgName: string,
  libRoot: string | undefined,
  presentFiles: ReadonlySet<string>,
): { readonly targetRoots: readonly string[]; readonly targets: readonly RustCrateTarget[] } => {
  const targetRoots: string[] = [];
  const targets: RustCrateTarget[] = libRoot === undefined ? [] : [{ kind: "lib", path: libRoot }];
  for (const kind of TARGET_KINDS) {
    const raw = manifest.doc[kind];
    for (const entry of Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]) {
      if (!table(entry)) continue;
      let targetPath: string | undefined;
      if (typeof entry.path === "string") {
        targetPath = join(dir, entry.path);
        targetRoots.push(targetPath);
      } else if (kind !== "lib" && typeof entry.name === "string") {
        const direct = join(dir, `${TARGET_DIRS[kind]}/${entry.name}.rs`);
        const nested = join(dir, `${TARGET_DIRS[kind]}/${entry.name}/main.rs`);
        const binMain = join(dir, "src/main.rs");
        targetPath = presentFiles.has(direct) ? direct : presentFiles.has(nested) ? nested
          : kind === "bin" && entry.name === pkgName && presentFiles.has(binMain) ? binMain : direct;
      }
      if (targetPath !== undefined && !targets.some((t) => t.kind === kind && t.path === targetPath)) {
        targets.push({ kind, path: targetPath });
      }
    }
  }
  return { targetRoots, targets };
};

/** First declaration line for each dotted TOML key, including keys inside inline tables. */
export const keyLines = (ast: import("toml-eslint-parser").AST.TOMLProgram): Manifest["lineOf"] => {
  const lines = new Map<string, number>();
  const note = (parts: readonly (string | number)[], line: number): void => {
    for (let i = 1; i <= parts.length; i += 1) {
      const key = JSON.stringify(parts.slice(0, i).map(String));
      if (!lines.has(key) || lines.get(key)! > line) lines.set(key, line);
    }
  };
  const name = (key: import("toml-eslint-parser").AST.TOMLKey["keys"][number]): string =>
    key.type === "TOMLBare" ? key.name : key.value;
  const walk = (prefix: readonly string[], entry: import("toml-eslint-parser").AST.TOMLKeyValue): void => {
    const parts = [...prefix, ...entry.key.keys.map(name)];
    note(parts, entry.loc.start.line);
    if (entry.value.type === "TOMLInlineTable") for (const child of entry.value.body) walk(parts, child);
  };
  for (const entry of ast.body[0]!.body) {
    if (entry.type === "TOMLKeyValue") walk([], entry);
    else {
      note(entry.resolvedKey, entry.loc.start.line);
      for (const child of entry.body) walk(entry.resolvedKey.map(String), child);
    }
  }
  return (parts) => lines.get(JSON.stringify(parts));
};

export const parseManifest = (
  parser: NonNullable<ReturnType<typeof loadTomlParser>>,
  file: string,
  text: string,
  limits: CargoLimitEntry[],
): Manifest | undefined => {
  try {
    const ast = parser.parseTOML(text);
    return { doc: parser.getStaticTOMLValue(ast) as Table, file, lineOf: keyLines(ast) };
  } catch (error) {
    const line = (error as { lineNumber?: number }).lineNumber;
    limits.push({ file, ...(line === undefined ? {} : { line }), kind: "parse-error", detail: error instanceof Error ? error.message : String(error) });
    return undefined;
  }
};

/** True when the manifest was captured and parses, whether or not it declares a package. */
export const isReadableManifest = (files: SnapshotFileSystem, file: string): boolean => {
  const parser = loadTomlParser();
  const text = files.text(file);
  return parser !== undefined && text !== undefined && parseManifest(parser, file, text, []) !== undefined;
};
