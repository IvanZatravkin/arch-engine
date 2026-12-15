/** Purpose: Serve one snapshot as a read-only file system; the only way providers see files. */
import path from "node:path";

import { evidenceIdentity, snapshotLimits, withCapturedEvidence, type Snapshot, type SnapshotIdentity, type SnapshotInput, type UncapturedEntry } from "./snapshot";

/** Read-only access to installed packages. The core never touches disk; a host adapter supplies this. */
export interface DependencyView {
  directoryExists(absolutePath: string): boolean;
  fileExists(absolutePath: string): boolean;
  readDirectory(absolutePath: string): readonly { readonly name: string; readonly isDirectory: boolean }[];
  readFile(absolutePath: string): string | undefined;
  realpath(absolutePath: string): string;
}

/** What every fact read through a catalog inherits: its snapshot, the dependency mode that ran, and what the capture hid. */
export interface FactProvenance {
  readonly dependencyTypes: "installed" | "off";
  readonly limits: readonly UncapturedEntry[];
  readonly snapshot: SnapshotIdentity;
}

export interface DirectoryEntry {
  readonly name: string;
  readonly isDirectory: boolean;
}

/** Files the compiler reads as code or data; it must never be told one exists that it cannot read. */
const compilerReadable = /\.(?:[cm]?[jt]sx?|json)$/iu;

/** `node_modules` is served only by the dependency view, so a pure snapshot run sees no installed package. */
const dependencyPath = /(?:^|\/)node_modules(?:\/|$)/u;

const slash = (value: string): string => value.split(path.sep).join("/");

export class SnapshotFileSystem {
  private readonly present: ReadonlySet<string>;
  private readonly children = new Map<string, Map<string, boolean>>();

  readonly snapshot: Snapshot;
  private readonly captureDigests?: SnapshotIdentity["captureDigests"];

  constructor(snapshot: SnapshotInput, private readonly dependencies?: DependencyView) {
    const complete = "directories" in snapshot && snapshot.directories !== undefined ? snapshot : { ...snapshot, directories: [] };
    const evidence = snapshot.evidence;
    this.snapshot = evidence === undefined ? complete : Object.freeze(withCapturedEvidence(complete, evidence));
    if (evidence?.history !== undefined || evidence?.profile !== undefined) {
      this.captureDigests = Object.freeze(evidenceIdentity(this.snapshot.evidence!));
    }
    this.present = new Set([
      ...Object.keys(snapshot.files),
      ...Object.keys(snapshot.links),
      ...snapshot.uncaptured.filter(({ kind }) => kind === "file").map(({ path: entry }) => entry),
    ]);
    for (const directory of this.snapshot.directories) {
      if (directory === "" || directory === ".") continue;
      this.children.set(directory, this.children.get(directory) ?? new Map());
      for (let child = directory; child !== "";) {
        const parent = path.posix.dirname(child) === "." ? "" : path.posix.dirname(child);
        this.children.set(parent, (this.children.get(parent) ?? new Map()).set(path.posix.basename(child), true));
        child = parent;
      }
    }
    for (const file of this.present) {
      for (let child = file, isDirectory = false; child !== "";) {
        const parent = path.posix.dirname(child) === "." ? "" : path.posix.dirname(child);
        this.children.set(parent, (this.children.get(parent) ?? new Map()).set(path.posix.basename(child), isDirectory));
        child = parent;
        isDirectory = true;
      }
    }
  }

  get root(): string {
    return this.snapshot.root;
  }

  get provenance(): FactProvenance {
    const { fingerprint, label, revision, root, source } = this.snapshot;
    return {
      dependencyTypes: this.dependencies === undefined ? "off" : "installed",
      limits: snapshotLimits(this.snapshot),
      snapshot: { fingerprint, label, revision, root, source,
        ...(this.captureDigests === undefined ? {} : { captureDigests: this.captureDigests }),
        ...(this.snapshot.evidence?.profile === undefined ? {} : { profileRevisionBinding: this.snapshot.evidence.profile.revisionBinding }),
      },
    };
  }

  /** Root-relative POSIX path, "" for the root, undefined outside it. */
  relative(absolutePath: string): string | undefined {
    const relative = slash(path.relative(this.root, path.resolve(this.root, absolutePath)));
    return relative === ".." || relative.startsWith("../") || path.isAbsolute(relative) ? undefined : relative;
  }

  absolute(relativePath: string): string {
    return path.posix.join(this.root, relativePath);
  }

  /** Existing files, captured or not, in path order. */
  listFiles(): readonly string[] {
    return [...this.present].sort();
  }

  /** The captured text of a root-relative path, as the file system read it. */
  text(relativePath: string): string | undefined {
    return this.snapshot.files[relativePath];
  }

  private viaDependencies(absolutePath: string): boolean {
    return dependencyPath.test(slash(path.resolve(this.root, absolutePath)));
  }

  fileExists(absolutePath: string): boolean {
    if (this.viaDependencies(absolutePath)) return this.dependencies?.fileExists(path.resolve(this.root, absolutePath)) ?? false;
    const relative = this.relative(absolutePath);
    return relative !== undefined && this.present.has(relative) && (this.text(relative) !== undefined || !compilerReadable.test(relative));
  }

  directoryExists(absolutePath: string): boolean {
    if (this.viaDependencies(absolutePath)) return this.dependencies?.directoryExists(path.resolve(this.root, absolutePath)) ?? false;
    const relative = this.relative(absolutePath);
    return relative !== undefined && (relative === "" || this.children.has(relative));
  }

  /** A file or directory exists. */
  exists(absolutePath: string): boolean {
    return this.fileExists(absolutePath) || this.directoryExists(absolutePath);
  }

  readFile(absolutePath: string): string | undefined {
    if (this.viaDependencies(absolutePath)) return this.dependencies?.readFile(path.resolve(this.root, absolutePath));
    const relative = this.relative(absolutePath);
    return relative === undefined ? undefined : this.text(relative);
  }

  readDirectory(absolutePath: string): readonly DirectoryEntry[] {
    if (this.viaDependencies(absolutePath)) return this.dependencies?.readDirectory(path.resolve(this.root, absolutePath)) ?? [];
    const relative = this.relative(absolutePath);
    return [...this.children.get(relative ?? "")?.entries() ?? []].map(([name, isDirectory]) => ({ isDirectory, name }));
  }

  /** Followed symlinks resolve to their real file; everything else is its own real path. */
  realpath(absolutePath: string): string {
    const resolved = path.resolve(this.root, absolutePath);
    if (this.viaDependencies(resolved)) return this.dependencies?.realpath(resolved) ?? resolved;
    const relative = this.relative(resolved);
    const target = relative === undefined ? undefined : this.snapshot.links[relative];
    return target === undefined ? resolved : this.absolute(target);
  }
}
