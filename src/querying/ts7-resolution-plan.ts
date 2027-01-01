/** Purpose: Plan captured module exceptions without re-entering the synchronous compiler channel. */
import path from "node:path";
import * as ast from "typescript7/ast";
import { createScanner, SyntaxKind } from "typescript7/ast";
import { ModuleKind, type ModuleResolutionEntry, type RawCompilerOptions, type ResolutionMode } from "typescript7/sync";

import type { Ts7Host } from "./ts7-host";
import { isBareSpecifier, manifestAt, mappedPaths } from "./ts7-resolution-targets";
import type { Lookup } from "./ts7-resolution-workspace";
import type { ModuleTarget } from "./typescript-evidence";

export interface Request {
  readonly directory: string;
  readonly name: string;
  readonly mode: ResolutionMode;
}

export const plainName = (name: string): string => {
  const suffix = name.slice(1).search(/[?#]/u);
  return suffix < 0 ? name : name.slice(0, suffix + 1);
};

/**
 * Look for candidate spellings, including in template expressions, JSX and JSDoc.
 * Starting a scanner at each marker avoids needing parser state for the enclosing text.
 * A false positive cannot create an edge. Only final program usage nodes can do that.
 */
export const candidateImports = (bytes: ReadonlyMap<string, string>): Map<string, Set<string>> => {
  const result = new Map<string, Set<string>>();
  const scanner = createScanner(true);
  for (const [file, text] of bytes) {
    if (!/\.[cm]?[jt]sx?$/iu.test(file)) continue;
    const directory = path.dirname(file);
    scanner.setText(text);
    for (const match of text.matchAll(/\b(?:import|from|require|module)\b/gu)) {
      scanner.resetTokenState(match.index + match[0].length);
      let token = scanner.scan();
      if (token === SyntaxKind.OpenParenToken) token = scanner.scan();
      if (token !== SyntaxKind.StringLiteral && token !== SyntaxKind.NoSubstitutionTemplateLiteral) continue;
      if (scanner.isUnterminated()) continue;
      const name = scanner.getTokenValue();
      if (!name || (!isBareSpecifier(name) && name === plainName(name))) continue;
      const names = result.get(directory) ?? new Set<string>();
      names.add(name);
      result.set(directory, names);
    }
  }
  return result;
};

/**
 * A baseUrl is a last-choice path pattern. TS7 applies module mode, package imports
 * and suffix rules to its substitution. An existing pattern never retries baseUrl.
 */
export const lookupOptions = (
  options: RawCompilerOptions, baseUrl: string | undefined, candidates: ReadonlyMap<string, ReadonlySet<string>>,
): RawCompilerOptions => {
  const paths = { ...options.paths };
  if (baseUrl !== undefined && !Object.hasOwn(paths, "*")) paths["*"] = [path.resolve(baseUrl, "*")];
  if (Object.keys(paths).length === 0) return options;
  // Preserve source order for patterns with equally long prefixes, including a trailing synthetic "*".
  const prefixes = new Set<string>();
  const tied = Object.keys(paths).some((key) => {
    if (!key.includes("*")) return false;
    const prefix = key.slice(0, key.indexOf("*"));
    if (prefixes.has(prefix)) return true;
    prefixes.add(prefix);
    return false;
  });
  if (tied) {
    const exact = new Map<string, string[]>();
    for (const names of candidates.values()) {
      for (const name of names) {
        for (const key of new Set([name, plainName(name)])) {
          if (!isBareSpecifier(key) || key.includes("*") || Object.hasOwn(paths, key)) continue;
          const mapped = mappedPaths(paths, key);
          if (mapped) exact.set(key, mapped.targets);
        }
      }
    }
    return { ...options, paths: { ...paths, ...Object.fromEntries(exact) } };
  }
  return { ...options, paths };
};

const modes = [ModuleKind.None, ModuleKind.CommonJS, ModuleKind.ESNext] as const;

export const staticEntries = (
  candidates: ReadonlyMap<string, ReadonlySet<string>>,
  prime: (requests: Request[]) => void,
  lookup: (name: string, directory: string, mode: ResolutionMode) => Lookup & { override: boolean },
): ModuleResolutionEntry[] => {
  const requests: Request[] = [];
  for (const [directory, names] of candidates) {
    for (const name of names) {
      for (const mode of modes) requests.push({ directory, name, mode });
    }
  }
  prime(requests);
  const entries: ModuleResolutionEntry[] = [];
  for (const { directory, name, mode } of requests) {
    const { resolved, override } = lookup(name, directory, mode);
    if (!override) continue;
    const result = resolved === undefined ? {} : {
      resolvedFileName: resolved.resolvedFileName, originalPath: resolved.originalPath, packageId: resolved.packageId,
    };
    entries.push({ containingDirectory: directory, moduleName: name, resolutionMode: mode, result });
  }
  return entries;
};

/** Excluded JS has no program metadata. Only captured manifests may supply its format. */
export function impliedFormat(host: Ts7Host, source: ast.SourceFile): ResolutionMode {
  if (host.sources.get(host.files.relative(source.fileName)!) === source) {
    const mode = host.program.getSourceFileMetadata(source.fileName)?.impliedNodeFormat;
    if (mode === ModuleKind.ESNext || mode === ModuleKind.CommonJS) return mode;
  }
  if (/\.m[jt]s$/iu.test(source.fileName)) return ModuleKind.ESNext;
  if (/\.c[jt]s$/iu.test(source.fileName)) return ModuleKind.CommonJS;
  const file = host.files.relative(source.fileName);
  if (file === undefined) return ModuleKind.None;
  for (let dir = path.posix.dirname(file); ; dir = path.posix.dirname(dir)) {
    const text = host.files.text(path.posix.join(dir, "package.json"));
    if (text !== undefined) return manifestAt(text)?.type === "module" ? ModuleKind.ESNext : ModuleKind.CommonJS;
    if (dir === ".") return ModuleKind.CommonJS;
  }
}

function syntaxMode(host: Ts7Host, literal: ast.StringLiteralLikeNode): ResolutionMode {
  const parent = literal.parent;
  if (ast.isExternalModuleReference(parent)) return ModuleKind.CommonJS;
  if (ast.isCallExpression(parent)) {
    return parent.expression.kind === SyntaxKind.ImportKeyword ? ModuleKind.ESNext : ModuleKind.CommonJS;
  }
  const site = ast.isLiteralTypeNode(parent) ? parent.parent : parent;
  if (ast.isImportDeclaration(site) || ast.isExportDeclaration(site) || ast.isImportTypeNode(site)) {
    const mode = site.attributes?.attributes.find((item) => item.name.text === "resolution-mode")?.value;
    if (mode && ast.isStringLiteral(mode)) {
      if (mode.text === "require") return ModuleKind.CommonJS;
      if (mode.text === "import") return ModuleKind.ESNext;
    }
  }
  const kind = host.options.module;
  if (kind === ModuleKind.CommonJS) return ModuleKind.CommonJS;
  if (kind !== undefined && kind >= ModuleKind.Node16 && kind <= ModuleKind.NodeNext) {
    return impliedFormat(host, literal.getSourceFile());
  }
  return ModuleKind.ESNext;
}

export function resolutionFor(host: Ts7Host, literal: ast.StringLiteralLikeNode): ModuleTarget {
  const source = literal.getSourceFile();
  const file = host.files.relative(source.fileName);
  if (file === undefined || host.syntaxFor(file) !== source) throw new Error("Module literal belongs to a different query session.");
  if (host.sources.get(file) === source) return host.resolutionOf(literal);
  return host.resolveFrom(file, literal.text, syntaxMode(host, literal));
}
