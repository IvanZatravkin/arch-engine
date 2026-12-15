/** Purpose: Share what every capture adapter decides: which files get their text read, and within which budget. */
import type { UncapturedEntry } from "./snapshot";

export interface CaptureOptions {
  /**
   * Extra files worth capturing beyond `required`. Defaults to TypeScript, JavaScript and JSON, which resolution may read anywhere.
   * Composes with `defaultExcluded`, so binary assets never consume the text budget even when a custom predicate is passed.
   */
  readonly capture?: (filePath: string) => boolean;
  readonly maxFileBytes?: number;
  readonly maxTotalBytes?: number;
  /** Files a query asked for, such as files to measure: budgeted last, so they can never starve sources, manifests or resolution. */
  readonly queried?: (filePath: string) => boolean;
  /** Files the run cannot do without, such as the config's sources: budgeted first, with the project manifests. */
  readonly required?: (filePath: string) => boolean;
  /** Throw on the first limit instead of recording it. */
  readonly strict?: boolean;
}

export type CaptureTier = 0 | 1 | 2 | 3;

export const defaultCapture = (filePath: string): boolean => /\.(?:[cm]?[jt]sx?|jsonc?)$/iu.test(filePath);

const BINARY_EXTENSIONS = /\.(?:png|jpe?g|gif|webp|avif|ico|bmp|tiff?|tga|dds|ktx2?|glb|psd|exr|hdr|woff2?|ttf|otf|eot|zip|gz|tgz|bz2|xz|7z|tar|pdf|wasm|mp[34]|ogg|wav|flac|aac|m4a|webm|mov|avi|mkv|exe|dll|so|dylib|a|lib|o|obj|pdb|class|jar|pyc|pyo|node|bin|dat|sqlite|db|dmg|apk|ipa)$/iu;

/** Binary assets are excluded from text capture regardless of a consumer `capture` filter, so they never consume the text budget. */
export const defaultExcluded = (filePath: string): boolean => BINARY_EXTENSIONS.test(filePath);

/** Manifests that load a project or decide a file's module format; selected ones are captured first. */
const manifest = (filePath: string): boolean => /(?:^|\/)(?:package|tsconfig[^/]*|jsconfig[^/]*)\.json$/u.test(filePath);

/** The `.git` and `node_modules` directories are never captured; the latter is the dependency view's business. */
export const excludedDirectory = (filePath: string): string | undefined => {
  const segments = filePath.split("/");
  const index = segments.findIndex((segment) => segment === ".git" || segment === "node_modules");
  return index < 0 ? undefined : segments.slice(0, index + 1).join("/");
};

/** Evaluate default binary exclusions and the selection union once per candidate before manifest promotion so rejected paths never enter budget tiers. */
export const captureTier = (
  filePath: string,
  { capture = defaultCapture, queried = () => false, required = () => false }: Pick<CaptureOptions, "capture" | "queried" | "required"> = {},
): CaptureTier => {
  if (defaultExcluded(filePath)) return 3;
  if (required(filePath)) return 0;
  const isCapture = capture(filePath);
  if (!isCapture && !queried(filePath)) return 3;
  return manifest(filePath) ? 0 : isCapture ? 1 : 2;
};

/** Decides, for every file the adapter found, whether its text is read; the rest become inventory entries. Tiers: required, default extras, queried. */
export const planCapture = (
  files: readonly { readonly path: string; readonly size: number; readonly tier?: CaptureTier }[],
  { capture = defaultCapture, maxFileBytes = 8 * 1024 * 1024, maxTotalBytes = 256 * 1024 * 1024, queried = () => false, required = () => false, strict = false }: CaptureOptions,
): { readonly read: ReadonlySet<string>; readonly skipped: readonly UncapturedEntry[] } => {
  const read = new Set<string>();
  const skipped: UncapturedEntry[] = [];
  const limit = (path: string, size: number, reason: "over-budget" | "too-large") => {
    if (strict) throw new Error(`Snapshot limit (${reason}): ${path}`);
    skipped.push({ kind: "file", path, reason, size });
  };
  const ranked = files.map((file) => ({ ...file, tier: file.tier ?? captureTier(file.path, { capture, queried, required }) }));
  for (const { path, size, tier } of ranked) if (tier === 3) skipped.push({ kind: "file", path, reason: "not-selected", size });
  let total = 0;
  for (const { path, size } of ranked.filter(({ tier }) => tier < 3).sort((left, right) => left.tier - right.tier)) {
    if (size > maxFileBytes) limit(path, size, "too-large");
    else if (total + size > maxTotalBytes) limit(path, size, "over-budget");
    else {
      total += size;
      read.add(path);
    }
  }
  return { read, skipped };
};
