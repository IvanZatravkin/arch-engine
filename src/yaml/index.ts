/** Purpose: Collect explicit YAML keys and sequence paths from captured document syntax. */
import path from "node:path";

import { isAlias, isMap, isPair, isScalar, isSeq, LineCounter, parseAllDocuments } from "yaml";

import { filesForPattern, globRegex, isExcludedDirectory } from "../core/source-globs";
import { collectFactCatalog, defineFactKey, type FactQuery, type QueryContext } from "../querying";
import type { SnapshotFileSystem } from "../snapshot";
import { canonicalConfigKey } from "../engine/cache";
import { idOf, type Entity, type Limit, type Location, type Relation } from "../engine/schema";
import type { EngineProvider } from "../engine/open";
import type { ProviderOutput } from "../engine/store";

export const YAML_PARSER_ASSET = { package: "yaml", version: "2.9.1", license: "ISC" } as const;

export interface YamlPathFact {
  readonly file: string;
  readonly name: string;
  readonly qualifiedName: string;
  readonly kind: "yaml-key" | "yaml-item";
  readonly location: Location;
  readonly parentId?: string;
}

export interface YamlFileFacts {
  readonly file: string;
  readonly declarations: readonly YamlPathFact[];
  readonly errors: readonly string[];
  readonly unknownPaths: readonly { readonly line?: number; readonly detail: string }[];
}

export const yamlFactsKey = defineFactKey<YamlFileFacts>("yaml-paths");

const defaultGlobs = ["**/*.yaml", "**/*.yml"];
const excluded = ["dist", "target"];
const collectorVersion = "u9-yaml-v1";
const contextFor = (files: SnapshotFileSystem, sourceModules: QueryContext["sourceModules"]): QueryContext => ({
  files, layers: [], project: undefined, rootDirectory: files.root, sourceModules, sourceRoots: ["."],
});

const universeOf = (files: SnapshotFileSystem, globs: readonly string[], skip: readonly string[]): string[] => {
  const patterns = globs.map(globRegex);
  return [...new Set([...files.listFiles(), ...files.provenance.limits.map(({ path: file }) => file)])]
    .filter((file) => patterns.some((pattern) => pattern.test(file)) &&
      !skip.some((directory) => file === directory || file.startsWith(`${directory}/`)) &&
      !isExcludedDirectory(path.posix.dirname(file), skip)).sort();
};

const collectFile = (file: string, source: string): YamlFileFacts => {
  const lineCounter = new LineCounter();
  try {
    const documents = parseAllDocuments(source, { lineCounter, merge: false, schema: "core" });
    const declarations: YamlPathFact[] = [];
    const unknownPaths: { line?: number; detail: string }[] = [];
    const location = (start: number, end: number): Location => {
      const from = lineCounter.linePos(start);
      let endOffset = end;
      if (endOffset > start && source[endOffset - 1] === "\n") endOffset -= 1;
      if (endOffset > start && source[endOffset - 1] === "\r") endOffset -= 1;
      const to = lineCounter.linePos(endOffset);
      return { column: from.col, file, line: from.line, endColumn: to.col, endLine: to.line };
    };
    const rangeOf = (node: unknown): readonly [number, number, number] | undefined => {
      if (node === null || typeof node !== "object") return undefined;
      const range = (node as { readonly range?: readonly [number, number, number] | null }).range;
      return range ?? undefined;
    };
    const addUnknown = (node: unknown, detail: string): void => {
      const range = rangeOf(node);
      unknownPaths.push({ ...(range === undefined ? {} : { line: lineCounter.linePos(range[0]).line }), detail });
    };
    const walk = (node: unknown, prefix: string, parentId: string): void => {
      if (isAlias(node)) {
        addUnknown(node, `YAML alias at ${file} is not expanded`);
        return;
      }
      if (isMap(node)) {
        for (const pair of node.items) {
          if (!isPair(pair) || !isScalar(pair.key) || pair.key.range === null || pair.key.range === undefined) {
            addUnknown(pair, "complex YAML key and its value are not collected");
            continue;
          }
          const key = String(pair.key.value);
          if (key === "<<") {
            addUnknown(pair.key, "YAML merge key and its merged paths are not collected");
            continue;
          }
          if (key.includes(".")) {
            addUnknown(pair.key, `dotted YAML key '${key}' and its nested paths are not collected`);
            continue;
          }
          const qualifiedName = prefix.length === 0 ? key : `${prefix}.${key}`;
          const valueRange = rangeOf(pair.value);
          const end = valueRange?.[1] ?? pair.key.range[1];
          const itemLocation = location(pair.key.range[0], end);
          const fact: YamlPathFact = {
            file, kind: "yaml-key", location: itemLocation, name: key, qualifiedName,
          };
          const id = idOf("yaml", "declaration", file, qualifiedName, itemLocation.line, itemLocation.column);
          declarations.push({ ...fact, parentId });
          walk(pair.value, qualifiedName, id);
        }
      } else if (isSeq(node)) {
        node.items.forEach((item, index) => {
          const range = rangeOf(item);
          if (range === undefined) {
            addUnknown(item, "YAML sequence item has no source range");
            return;
          }
          const segment = String(index);
          const qualifiedName = prefix.length === 0 ? segment : `${prefix}.${segment}`;
          const itemLocation = location(range[0], range[1]);
          const id = idOf("yaml", "declaration", file, qualifiedName, itemLocation.line, itemLocation.column);
          declarations.push({ file, kind: "yaml-item", location: itemLocation, name: segment, parentId, qualifiedName });
          walk(item, qualifiedName, id);
        });
      }
    };
    const moduleId = idOf("yaml", "module", file, "<module>", 1, 1);
    if (documents[0] !== undefined) walk(documents[0].contents, "", moduleId);
    const errors = documents.flatMap(({ errors: parseErrors }) => parseErrors.map((error) => error.message));
    if (documents.length > 1) errors.push("multiple YAML documents are not collected beyond the first document");
    return { declarations, errors, file, unknownPaths };
  } catch (error) {
    return { declarations: [], errors: [`YAML parser failed: ${(error as Error).message}`], file, unknownPaths: [] };
  }
};

const collectQuery: FactQuery<YamlFileFacts> = {
  key: yamlFactsKey,
  collect(context) {
    return context.sourceModules.flatMap(({ filePath }) => {
      const text = context.files.text(filePath);
      return text === undefined ? [] : [collectFile(filePath, text)];
    });
  },
};

const moduleEntity = (file: string): Entity => ({
  certainty: "syntax", id: idOf("yaml", "module", file, "<module>", 1, 1), kind: "module",
  location: { column: 1, file, line: 1 }, name: path.posix.basename(file), provider: "yaml", qualifiedName: file, subkind: "source",
});

const normalise = (facts: readonly YamlFileFacts[], universe: readonly string[]): ProviderOutput => {
  const entities: Entity[] = [];
  const relations: Relation[] = [];
  const limits: Limit[] = [];
  const limitFamilies = new Map<Limit, readonly string[]>();
  for (const { file, declarations, errors, unknownPaths } of facts) {
    entities.push(moduleEntity(file));
    const module = entities.at(-1)!;
    for (const detail of errors) {
      const limit: Limit = { detail, kind: "parse-error", location: { file }, provider: "yaml" };
      limits.push(limit);
      limitFamilies.set(limit, ["declaration"]);
    }
    for (const unknown of unknownPaths) {
      const limit: Limit = { detail: unknown.detail, kind: "not-collected", location: { file, ...(unknown.line === undefined ? {} : { line: unknown.line }) }, provider: "yaml" };
      limits.push(limit);
      limitFamilies.set(limit, ["declaration"]);
    }
    for (const fact of declarations) {
      const entity: Entity = {
        certainty: "syntax", id: idOf("yaml", "declaration", file, fact.qualifiedName, fact.location.line, fact.location.column),
        kind: "declaration", location: fact.location, name: fact.name, provider: "yaml", qualifiedName: fact.qualifiedName, subkind: fact.kind,
      };
      entities.push(entity);
      relations.push({ certainty: "syntax", from: fact.parentId ?? module.id, kind: "contains", location: fact.location, provider: "yaml", resolved: true, to: entity.id });
    }
  }
  return { collected: new Set(["module", "declaration"]), entities, limitFamilies, limits, provider: "yaml", relations, universe };
};

export interface YamlOptions {
  readonly globs?: readonly string[];
  readonly excludedDirectories?: readonly string[];
}

export const yaml = (options: YamlOptions = {}): EngineProvider => {
  const globs = options.globs ?? defaultGlobs;
  const skip = options.excludedDirectories ?? excluded;
  return {
    collect(files) {
      const sourceModules = [...new Set(globs.flatMap((glob) => filesForPattern(files, glob, skip)))].sort()
        .map((filePath) => ({ filePath, kind: "production" as const }));
      const catalog = collectFactCatalog(contextFor(files, sourceModules), [collectQuery]);
      const universe = universeOf(files, globs, skip);
      return { catalog, factKeys: [yamlFactsKey], output: normalise(catalog.read(yamlFactsKey), universe) };
    },
    configKey: canonicalConfigKey({
      excludedDirectories: skip, globs, name: "yaml", parser: YAML_PARSER_ASSET.version, version: collectorVersion,
    }),
    excludedDirectories: skip,
    name: "yaml",
    sourceGlobs: globs,
    sources: (files) => universeOf(files, globs, skip),
  };
};
