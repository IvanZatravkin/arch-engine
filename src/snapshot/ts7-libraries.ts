import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

interface Ts7Libraries {
  readonly executable: string;
  readonly libraries: ReadonlyMap<string, string>;
  readonly defaultLibPath: string;
  readonly identity: string | undefined;
}

const version = "7.1.2";
const nativeName = `@typescript/typescript-${process.platform}-${process.arch}`;
const virtualRoot = "/__arch_engine_ts7__/lib";
const defaultLibPath = `${virtualRoot}/lib.d.ts`;
let installed: Ts7Libraries | undefined;

const assertPackage = (file: string, name: string): void => {
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  if (manifest.name !== name || manifest.version !== version) {
    throw new Error(`Expected ${name}@${version}, found ${manifest.name}@${manifest.version}.`);
  }
};

const nativeDirectory = (): string => {
  const client = require.resolve("typescript7/package.json");
  assertPackage(client, "typescript");
  // The optional binary is a dependency of the compiler, independent of the analysed workspace.
  const native = createRequire(client).resolve(`${nativeName}/package.json`);
  assertPackage(native, nativeName);
  return path.join(path.dirname(native), "lib");
};

const producerIdentity = (executable: string, libraries: ReadonlyMap<string, string>): string | undefined => {
  const hash = createHash("sha256");
  try {
    hash.update(fs.readFileSync(executable));
  } catch {
    // An execute-only compiler can still serve queries, but its output cannot be cached.
    return undefined;
  }
  for (const [file, content] of libraries) hash.update(JSON.stringify([file, content]));
  return `typescript/${version}:${nativeName}/${version}:sha256/${hash.digest("hex")}`;
};

const readLibraries = (): Ts7Libraries => {
  const dir = nativeDirectory();
  const executable = path.join(dir, process.platform === "win32" ? "tsc.exe" : "tsc");
  if (!fs.statSync(executable).isFile()) throw new Error("Missing TypeScript executable.");
  const libraries = new Map<string, string>();
  for (const file of fs.readdirSync(dir).sort()) {
    if (!/^lib(?:\.[\w-]+)*\.d\.ts$/.test(file)) continue;
    libraries.set(`${virtualRoot}/${file}`, fs.readFileSync(path.join(dir, file), "utf8"));
  }
  if (!libraries.has(defaultLibPath)) throw new Error("Missing lib.d.ts.");
  return { executable, libraries, defaultLibPath, identity: producerIdentity(executable, libraries) };
};

/** Only the engine's pinned compiler distribution can supply default library bytes. */
export const loadTs7Libraries = (): Ts7Libraries => {
  try {
    installed ??= readLibraries();
  } catch (cause) {
    throw new Error(`Cannot load TypeScript ${version}. Install its optional dependency ${nativeName}@${version} with its libraries.`, { cause });
  }
  return { ...installed, libraries: new Map(installed.libraries) };
};
