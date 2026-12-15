/** Inert CPU-profile evidence attached to a captured source revision. */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface CpuProfileCapture {
  readonly revision: string;
  readonly revisionBinding: "manifest" | "asserted";
  readonly profile: string;
  readonly sourceRoot?: string;
  readonly maps: readonly { readonly script: string; readonly text?: string }[];
}

export type CpuProfileInput =
  | { readonly profile: string; readonly revision: string; readonly sourceRoot?: string }
  | { readonly manifest: string; readonly revision?: string };

const MAX_BYTES = 64 * 1024 * 1024;
const decode = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const text = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export const captureCpuProfile = (input: CpuProfileInput): CpuProfileCapture => {
  let remaining = MAX_BYTES;
  const read = (file: string, expected?: string): string => {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW);
    try {
      const { size, mode } = fs.fstatSync(fd);
      if ((mode & fs.constants.S_IFMT) !== fs.constants.S_IFREG || size > remaining) {
        throw new Error(`CPU capture requires bounded regular files: ${file}`);
      }
      const bytes = Buffer.alloc(size + 1);
      let length = 0;
      while (length < bytes.length) {
        const count = fs.readSync(fd, bytes, length, bytes.length - length, null);
        if (count === 0) break;
        length += count;
      }
      if (length !== size) throw new Error(`CPU capture file changed while reading: ${file}`);
      remaining -= size;
      const data = bytes.subarray(0, length);
      if (expected !== undefined && createHash("sha256").update(data).digest("hex") !== expected) {
        throw new Error(`CPU capture SHA-256 mismatch: ${file}`);
      }
      return decode.decode(data);
    } finally {
      fs.closeSync(fd);
    }
  };
  if ("profile" in input) {
    if (!text(input.revision)) throw new Error("A bare CPU profile needs an explicit source revision.");
    const { sourceRoot } = input;
    if (sourceRoot !== undefined && !text(sourceRoot)) throw new Error("CPU profile sourceRoot must be a directory path.");
    return { revision: input.revision, revisionBinding: "asserted", profile: read(fs.realpathSync(input.profile)),
      sourceRoot: sourceRoot === undefined || path.win32.isAbsolute(sourceRoot) ? sourceRoot : path.resolve(sourceRoot), maps: [] };
  }
  const manifest = fs.realpathSync(input.manifest);
  const root = path.dirname(manifest);
  const data: unknown = JSON.parse(read(manifest));
  if (!record(data) || (data.schemaVersion !== undefined && data.schemaVersion !== 1) || !text(data.cpuProfilePath) ||
    (data.revision !== undefined && !text(data.revision)) || (data.sourceRoot !== undefined && !text(data.sourceRoot)) ||
    (data.bundles !== undefined && !Array.isArray(data.bundles))) throw new Error("Invalid CPU capture manifest.");

  const revision = data.revision ?? input.revision;
  if (!text(revision)) throw new Error("CPU capture manifest needs a source revision or an explicit assertion.");
  const readSidecar = (file: string, expected: unknown): string => {
    if (path.isAbsolute(file) || file.split(/[/\\\\]/u).includes("..")) throw new Error(`CPU capture sidecar escapes its manifest: ${file}`);
    const resolved = fs.realpathSync(path.resolve(root, file));
    const relative = path.relative(root, resolved);
    if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      throw new Error(`CPU capture sidecar escapes its manifest: ${file}`);
    }
    if (expected !== undefined && (typeof expected !== "string" || !/^[0-9a-f]{64}$/u.test(expected))) {
      throw new Error(`Invalid CPU capture SHA-256: ${file}`);
    }
    return read(resolved, expected);
  };
  const profile = readSidecar(data.cpuProfilePath, data.cpuProfileSha256);
  const maps = (data.bundles ?? []).map((bundle: unknown) => {
    if (!record(bundle) || !text(bundle.bundlePath) || (bundle.sourceMapPath !== undefined && !text(bundle.sourceMapPath))) {
      throw new Error("Invalid CPU capture bundle.");
    }
    if (bundle.sourceMapPath === undefined) return { script: bundle.bundlePath };
    try {
      return { script: bundle.bundlePath, text: readSidecar(bundle.sourceMapPath, bundle.sourceMapSha256) };
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
      return { script: bundle.bundlePath };
    }
  });
  return { revision, revisionBinding: data.revision === undefined ? "asserted" : "manifest", profile, sourceRoot: data.sourceRoot, maps };
};
