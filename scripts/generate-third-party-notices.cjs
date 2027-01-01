const { execFileSync } = require("node:child_process");
const { existsSync, readdirSync, readFileSync, writeFileSync } = require("node:fs");
const { createHash } = require("node:crypto");
const path = require("node:path");
const { parse } = require("yaml");
const { readPinnedRustGrammar, rustGrammarSource, rustGrammarShipped, rustGrammarSha256 } = require("./rust-grammar-asset.cjs");
const { TREE_SITTER_GRAMMAR_ASSETS, shippedGrammarDir, verifyTreeSitterGrammarAssets } = require("./tree-sitter-grammar-assets.cjs");

const PLACEHOLDER_PATTERN = /<\s*(?:copyright\s+holder|package\s+name|repo\s+url|license)\s*>/i;
const UNUSABLE_LICENSE_PATTERN = /^(unknown|unlicensed|see\s+license\s+in|file:)/i;

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const packageIdentity = (key) => {
  const ref = key.replace(/^\//, "").split("(")[0];
  const at = ref.lastIndexOf("@");
  if (at < 1) throw new Error(`Invalid lockfile package key: ${key}`);
  return { name: ref.slice(0, at), version: ref.slice(at + 1) };
};

const lockGraph = (text) => {
  const lock = parse(text);
  if (!lock?.importers?.["."] || !lock.packages || !lock.snapshots) {
    throw new Error("Lockfile must contain root importer, packages, and snapshots");
  }
  return lock;
};

const resolveLockEntry = (name, version) => {
  if (typeof version !== "string" || !version || version.startsWith("link:")) {
    throw new Error(`No locked version for production dependency ${name}`);
  }
  // pnpm records an npm alias with the resolved package name in its version field.
  const ref = version.replace(/^npm:/, "");
  const key = ref.split("(")[0].lastIndexOf("@") > 0 ? ref : `${name}@${ref}`;
  return { key, identity: packageIdentity(key) };
};

const lockedRuntimeClosure = (lock) => {
  const importer = lock.importers["."];
  const pending = Object.entries({ ...importer.dependencies, ...importer.optionalDependencies })
    .map(([name, record]) => ({ name, version: typeof record === "string" ? record : record?.version }));
  const closure = new Map();
  const visited = new Set();
  while (pending.length) {
    const { name, version } = pending.pop();
    const { key, identity } = resolveLockEntry(name, version);
    const baseKey = `${identity.name}@${identity.version}`;
    const packageKey = lock.packages[baseKey]
      ? baseKey
      : Object.keys(lock.packages).find((candidate) => {
        const item = packageIdentity(candidate);
        return item.name === identity.name && item.version === identity.version;
      });
    if (!packageKey) throw new Error(`No lock package metadata for production package ${key}`);
    closure.set(baseKey, { name: identity.name, version: identity.version, packageKey });
    const snapshotKey = lock.snapshots[key]
      ? key
      : Object.keys(lock.snapshots).find((candidate) => {
        const item = packageIdentity(candidate);
        return item.name === identity.name && item.version === identity.version;
      });
    if (!snapshotKey) throw new Error(`No locked dependency graph for production package ${key}`);
    if (visited.has(snapshotKey)) continue;
    visited.add(snapshotKey);
    const snapshot = lock.snapshots[snapshotKey];
    pending.push(
      ...Object.entries({ ...snapshot.dependencies, ...snapshot.optionalDependencies })
        .map(([dependencyName, dependencyVersion]) => ({
          name: dependencyName,
          version: typeof dependencyVersion === "string" ? dependencyVersion : dependencyVersion?.version,
        })),
    );
  }
  return closure;
};

const lockedPeerVersion = (lock, name, range) => {
  if (typeof range !== "string" || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(range)) {
    throw new Error(`Optional peer ${name} must use an exact version to resolve from the lockfile: ${range}`);
  }
  const match = Object.keys(lock.packages).map(packageIdentity)
    .find((pkg) => pkg.name === name && pkg.version === range);
  if (!match) throw new Error(`No locked version for optional peer dependency ${name}@${range}`);
  return match.version;
};

const repositoryUrl = (repository) => {
  if (typeof repository === "string" && repository.trim()) return repository.trim();
  if (repository && typeof repository === "object" && typeof repository.url === "string" && repository.url.trim()) {
    return repository.url.trim();
  }
  return undefined;
};

const manifestLicense = (manifest) => {
  if (typeof manifest?.license === "string") return manifest.license;
  if (manifest?.license && typeof manifest.license === "object" && typeof manifest.license.type === "string") {
    return manifest.license.type;
  }
  if (Array.isArray(manifest?.licenses)) {
    const values = manifest.licenses
      .map((item) => (typeof item === "string" ? item : item?.type))
      .filter((item) => typeof item === "string" && item.trim());
    if (values.length) return values.join(" OR ");
  }
  return undefined;
};

const readManifestIfMatch = (manifestPath, name, version) => {
  if (!existsSync(manifestPath)) return null;
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (manifest?.name !== name || manifest?.version !== version) return null;
  return {
    name,
    version,
    license: manifestLicense(manifest),
    url: manifest.homepage || repositoryUrl(manifest.repository),
    packagePath: path.dirname(manifestPath),
  };
};

const readStorePackage = (root, name, version) => {
  const storeRoot = path.join(root, "node_modules", ".pnpm");
  if (existsSync(storeRoot)) {
    const prefix = `${name.replaceAll("/", "+")}@${version}`;
    const direct = readManifestIfMatch(path.join(storeRoot, prefix, "node_modules", name, "package.json"), name, version);
    if (direct) return direct;
    for (const entry of readdirSync(storeRoot)) {
      if (entry === prefix || entry.startsWith(`${prefix}_`) || entry.startsWith(`${prefix}(`)) {
        const found = readManifestIfMatch(path.join(storeRoot, entry, "node_modules", name, "package.json"), name, version);
        if (found) return found;
      }
    }
  }
  return readManifestIfMatch(path.join(root, "node_modules", name, "package.json"), name, version);
};

const verifyInstalledStoreLock = (root, lock, expectedRuntime) => {
  const installedLockPath = path.join(root, "node_modules", ".pnpm", "lock.yaml");
  if (!existsSync(installedLockPath)) return;
  const installedLock = lockGraph(readFileSync(installedLockPath, "utf8"));
  for (const { packageKey } of expectedRuntime.values()) {
    const lockedIntegrity = lock.packages[packageKey]?.resolution?.integrity;
    const installedIntegrity = installedLock.packages[packageKey]?.resolution?.integrity;
    if (lockedIntegrity && installedIntegrity && lockedIntegrity !== installedIntegrity) {
      throw new Error(`Installed store lockfile conflicts with pnpm-lock.yaml for ${packageKey}`);
    }
  }
};

const runPnpm = (run, root, args) => run("pnpm", args, {
  cwd: root,
  encoding: "utf8",
  env: { ...process.env, pnpm_config_verify_deps_before_run: "false" },
});

const flatten = (groups) => Object.entries(groups).flatMap(([groupLicense, entries]) => entries.map((entry) => ({
  name: entry.name,
  versions: entry.versions,
  license: entry.license ?? groupLicense,
  url: entry.homepage,
  paths: entry.paths,
})));

const validate = (entry) => {
  if (!entry.version) throw new Error(`Missing locked version for ${entry.name}`);
  if (typeof entry.license !== "string" || !entry.license.trim()
    || UNUSABLE_LICENSE_PATTERN.test(entry.license.trim())
    || PLACEHOLDER_PATTERN.test(entry.license)) {
    throw new Error(`Missing usable license metadata for ${entry.name}@${entry.version}`);
  }
};

const validateRootMetadata = (root, manifest) => {
  if (manifest.license !== undefined) {
    const license = manifestLicense(manifest);
    if (typeof license !== "string" || !license.trim() || PLACEHOLDER_PATTERN.test(license)) {
      throw new Error("Missing or placeholder license metadata in package.json");
    }
  }
  if (typeof manifest.name === "string" && PLACEHOLDER_PATTERN.test(manifest.name)) {
    throw new Error("Placeholder package name in package.json");
  }
  for (const file of ["LICENSE", "release.config.json"]) {
    const filePath = path.join(root, file);
    if (existsSync(filePath) && PLACEHOLDER_PATTERN.test(readFileSync(filePath, "utf8"))) {
      throw new Error(`Placeholder metadata found in ${file}`);
    }
  }
};

const lineFor = ({ name, version, license, url }) => {
  validate({ name, version, license });
  return `- \`${name}@${version}\` — ${license}${url ? ` ([source](${url}))` : ""}`;
};

const verifyRustGrammarAsset = (root) => {
  const sourcePath = path.join(root, rustGrammarSource);
  const shippedPath = path.join(root, rustGrammarShipped);
  if (!existsSync(sourcePath) || !existsSync(shippedPath)) {
    throw new Error("Both source and shipped Rust grammar WASM assets are required to generate notices");
  }
  readPinnedRustGrammar(sourcePath);
  readPinnedRustGrammar(shippedPath);
};

const sortedLines = (entries) => [...entries]
  .sort((a, b) => compare(a.name, b.name) || compare(a.version, b.version)
    || compare(a.license, b.license) || compare(a.url ?? "", b.url ?? ""))
  .map(lineFor);

const cargoCrates = (metadata) => {
  const nodes = new Map((metadata.resolve?.nodes ?? []).map((node) => [node.id, node]));
  const packages = new Map((metadata.packages ?? []).map((pkg) => [pkg.id, pkg]));
  const pending = metadata.resolve?.root ? [metadata.resolve.root] : [...(metadata.workspace_members ?? [])];
  const visited = new Set();
  const selected = new Set();
  while (pending.length) {
    const id = pending.pop();
    if (visited.has(id)) continue;
    visited.add(id);
    const node = nodes.get(id);
    for (const dependency of node?.deps ?? []) {
      const runtimeOrBuild = (dependency.dep_kinds ?? []).some(({ kind }) => kind !== "dev");
      if (!runtimeOrBuild) continue;
      pending.push(dependency.pkg);
      selected.add(dependency.pkg);
    }
  }
  const crates = [...selected].map((id) => {
    const pkg = packages.get(id);
    if (!pkg) throw new Error(`Missing Cargo package metadata for ${id}`);
    return pkg;
  }).filter((pkg) => pkg.source).map(({ name, version, license, repository, homepage }) => ({
    name,
    version,
    license,
    url: repository || homepage,
  }));
  if (!crates.length) throw new Error("No locked Rust crates resolved for the bundled WGSL validator");
  return crates;
};

const resolveViewMetadata = (run, root, name, version, errorMessage) => {
  const stored = readStorePackage(root, name, version);
  if (stored) return stored;
  let metadata;
  try {
    metadata = JSON.parse(runPnpm(run, root, ["view", `${name}@${version}`, "license", "homepage", "--json"]));
  } catch {
    throw new Error(errorMessage);
  }
  if (!metadata || typeof metadata !== "object") throw new Error(errorMessage);
  return { name, version, license: metadata.license, url: metadata.url ?? metadata.homepage };
};

const generate = (root, run = execFileSync) => {
  const manifest = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  validateRootMetadata(root, manifest);
  const lock = lockGraph(readFileSync(path.join(root, "pnpm-lock.yaml"), "utf8"));
  const expectedRuntime = lockedRuntimeClosure(lock);
  const installedByKey = new Map();
  let usedLicensesCommand = false;
  try {
    const installed = flatten(JSON.parse(runPnpm(run, root, ["licenses", "ls", "--json", "--prod"])));
    for (const entry of installed) {
      for (const [index, version] of (entry.versions ?? []).entries()) {
        const dep = lock.importers["."].dependencies?.[entry.name];
        const identity = dep?.specifier?.startsWith("npm:") ? resolveLockEntry(entry.name, dep.version).identity : entry;
        installedByKey.set(`${identity.name}@${version}`, { ...entry, name: identity.name, version, packagePath: entry.paths?.[index] });
      }
    }
    usedLicensesCommand = true;
  } catch {
    if (!existsSync(path.join(root, "node_modules"))) {
      throw new Error("Could not read installed production licenses via pnpm and no local node_modules store exists");
    }
    verifyInstalledStoreLock(root, lock, expectedRuntime);
  }

  const runtimeEntries = [];
  for (const [key, { name, version }] of expectedRuntime) {
    const metadata = installedByKey.get(key)
      ?? resolveViewMetadata(run, root, name, version, `Could not read registry metadata for locked production package ${key}`);
    const entry = { name, version, license: metadata.license, url: metadata.url ?? metadata.homepage, packagePath: metadata.packagePath };
    validate(entry);
    runtimeEntries.push(entry);
  }
  if (usedLicensesCommand) {
    const expectedKeys = new Set(expectedRuntime.keys());
    for (const [key, entry] of installedByKey) {
      validate(entry);
      if (!expectedKeys.has(key)) throw new Error(`Unexpected installed production package outside the lock closure: ${key}`);
    }
  }

  const sections = ["# Third-party notices", "", "## Runtime dependency closure", "", ...sortedLines(runtimeEntries), ""];
  const peerEntries = Object.entries(manifest.peerDependenciesMeta ?? {})
    .filter(([, metadata]) => metadata.optional)
    .map(([name]) => {
      const version = lockedPeerVersion(lock, name, manifest.peerDependencies?.[name]);
      return resolveViewMetadata(
        run,
        root,
        name,
        version,
        `Could not read registry metadata for optional peer dependency ${name}@${version}`,
      );
    });
  if (peerEntries.length) {
    sections.push("## Optional peer dependencies", "", ...sortedLines(peerEntries), "",
      "These parsers are installed by consumers and are not bundled by this package.", "");
  }

  verifyRustGrammarAsset(root);
  sections.push("## Bundled Rust grammar", "",
    "- `tree-sitter-rust@0.24.2` — MIT ([source](https://github.com/tree-sitter/tree-sitter-rust))",
    "- Upstream release: [v0.24.2](https://github.com/tree-sitter/tree-sitter-rust/releases/tag/v0.24.2), commit `77a3747266f4d621d0757825e6b11edcbf991ca5`.", "",
    "- Copyright (c) 2017 Maxim Sokolov. The MIT permission notice is included in [LICENSE](LICENSE).", "",
    `Bundled asset: \`${rustGrammarShipped}\` ([upstream WASM](https://github.com/tree-sitter/tree-sitter-rust/releases/download/v0.24.2/tree-sitter-rust.wasm), SHA-256 \`${rustGrammarSha256}\`).`, "");

  verifyTreeSitterGrammarAssets(root);
  sections.push("## Bundled tree-sitter grammars", "");
  for (const asset of TREE_SITTER_GRAMMAR_ASSETS) {
    sections.push(
      `- \`${asset.packageName}@${asset.version}\` — ${asset.licence} ([source](${asset.upstreamUrl}))`,
      `- Upstream release: [${asset.upstreamTag}](${asset.upstreamUrl}/releases/tag/${asset.upstreamTag}).`,
      `- ${asset.copyright}. Full ${asset.licence} notice: [${asset.licenseFile}](${shippedGrammarDir}/${asset.licenseFile}).`,
      `- Bundled asset: \`${shippedGrammarDir}/${asset.wasmFile}\` ([upstream WASM](${asset.wasmUrl}), SHA-256 \`${asset.sha256}\`).`,
      "",
    );
  }

  const typescriptRuntime = runtimeEntries.find(({ name }) => name === "typescript");
  if (typescriptRuntime) {
    if (typeof typescriptRuntime.packagePath !== "string" || !typescriptRuntime.packagePath.trim()) {
      throw new Error("Cannot locate the typescript runtime package for Apache-2.0 attribution");
    }
    const licensePath = path.join(typescriptRuntime.packagePath, "LICENSE");
    const licenseText = existsSync(licensePath) ? readFileSync(licensePath, "utf8") : "";
    if (!licenseText.includes("Apache License") || !licenseText.includes("Version 2.0")) {
      throw new Error("TypeScript runtime Apache-2.0 attribution is missing");
    }
    if (!existsSync(path.join(typescriptRuntime.packagePath, "NOTICE.txt"))) {
      throw new Error("TypeScript runtime NOTICE.txt is missing");
    }
  }

  const cargoLock = path.join(root, "src/wgsl/naga-bridge/Cargo.lock");
  if (existsSync(cargoLock)) {
    // --filter-platform wasm32-unknown-unknown keeps normal WASM and active build/proc-macro crates
    // while excluding target-inactive Cargo.lock entries (e.g. half -> crunchy under cfg(target_arch = "spirv")).
    const metadata = JSON.parse(run("cargo", [
      "metadata", "--locked", "--format-version", "1",
      "--filter-platform", "wasm32-unknown-unknown",
      "--manifest-path", path.join(path.dirname(cargoLock), "Cargo.toml"),
    ], { cwd: root, encoding: "utf8" }));
    const sourceWasm = path.join(root, "src/wgsl/naga_bridge.wasm");
    const shippedWasm = path.join(root, "dist/cjs/wgsl/naga_bridge.wasm");
    if (!existsSync(sourceWasm) || !existsSync(shippedWasm)) {
      throw new Error("Both source and shipped Naga WASM assets are required to generate notices");
    }
    const sourceBytes = readFileSync(sourceWasm);
    const shippedBytes = readFileSync(shippedWasm);
    if (!sourceBytes.equals(shippedBytes)) throw new Error("Source and shipped Naga WASM assets differ");
    const crates = cargoCrates(metadata);
    crates.forEach((crate) => validate(crate));
    sections.push("## Bundled WGSL validator", "",
      "The Naga validator is compiled into the shipped WASM asset from the locked Rust crate graph:", "",
      ...sortedLines(crates), "",
      `Bundled asset: \`dist/cjs/wgsl/naga_bridge.wasm\` (SHA-256 \`${createHash("sha256").update(shippedBytes).digest("hex")}\`).`, "");
  }

  const output = `${sections.join("\n").trimEnd()}\n`;
  if (PLACEHOLDER_PATTERN.test(output)) {
    throw new Error("Generated notices contain unresolved placeholder metadata");
  }
  return output;
};

const writeNotices = (root, run = execFileSync) => {
  const output = generate(root, run);
  writeFileSync(path.join(root, "THIRD_PARTY_NOTICES.md"), output);
  return output;
};

if (require.main === module) {
  const root = path.resolve(__dirname, "..");
  const output = process.argv.includes("--stdout") ? generate(root) : writeNotices(root);
  if (process.argv.includes("--stdout")) process.stdout.write(output);
}

module.exports = { generate, verifyRustGrammarAsset, verifyTreeSitterGrammarAssets, writeNotices };
