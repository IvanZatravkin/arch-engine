/** Purpose: Collect Go declarations, methods and named struct fields from captured source. */
import path from "node:path";

import { globRegex, isExcludedDirectory } from "../core/source-globs";
import { collectFactCatalog, defineFactKey, type FactQuery, type QueryContext } from "../querying";
import type { SnapshotFileSystem } from "../snapshot";
import { idOf, type Entity, type Limit, type Location, type Relation } from "../engine/schema";
import type { EngineProvider } from "../engine/open";
import type { ProviderOutput } from "../engine/store";

import { type GoDefinitionCapture, type GoParser } from "./syntax";

export const GO_PARSER_ASSET = {
  package: "tree-sitter-go",
  version: "0.25.0",
  license: "MIT",
  files: ["tree-sitter-go.wasm", "queries/tags.scm"],
} as const;

export interface GoFact {
  readonly file: string;
  readonly name: string;
  readonly qualifiedName: string;
  readonly kind: string;
  readonly entityKind: "declaration" | "member";
  readonly location: Location;
  readonly parentQualifiedName?: string;
  readonly parentLocation?: Location;
}

export interface GoFileFacts {
  readonly file: string;
  readonly declarations: readonly GoFact[];
  readonly error?: string;
}

export const goFactsKey = defineFactKey<GoFileFacts>("go-symbols");

const defaultGlobs = ["**/*.go"];
const excluded = ["dist", "target"];
const collectorVersion = "u9-go-v1";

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

const moduleEntity = (file: string): Entity => ({
  certainty: "syntax", id: idOf("go", "module", file, "<module>", 1, 1), kind: "module",
  location: { column: 1, file, line: 1 }, name: path.posix.basename(file), provider: "go", qualifiedName: file, subkind: "source",
});

const nodeKey = (node: GoDefinitionCapture["node"]): string => `${node.startIndex}:${node.endIndex}:${node.type}`;

const receiverType = (node: GoDefinitionCapture["node"]): string | undefined => {
  const receiver = node.childForFieldName("receiver");
  if (receiver === null) return undefined;
  const pending = [...receiver.namedChildren];
  while (pending.length > 0) {
    const current = pending.shift()!;
    if (current.type === "type_identifier") return current.text;
    pending.unshift(...current.namedChildren);
  }
  return undefined;
};

const collectFile = (parser: GoParser, file: string, source: string): GoFileFacts => {
  const tree = parser.parse(source);
  if (tree === null) return { file, declarations: [], error: "tree-sitter-go returned no syntax tree" };
  try {
    const captures = parser.definitions(tree.rootNode);
    const unique = new Map<string, GoDefinitionCapture>();
    for (const capture of captures) unique.set(`${nodeKey(capture.node)}:${capture.kind}:${capture.name}`, capture);
    const firstByNode = new Map<string, GoDefinitionCapture>();
    for (const capture of unique.values()) firstByNode.set(nodeKey(capture.node), capture);
    const preliminary = [...unique.values()].map((capture) => {
      const isMember = capture.kind === "method" || capture.kind === "field";
      let parent = capture.node.parent;
      let parentCapture: GoDefinitionCapture | undefined;
      while (parent !== null && parent !== undefined) {
        parentCapture = firstByNode.get(nodeKey(parent));
        if (parentCapture !== undefined) break;
        parent = parent.parent;
      }
      const receiver = capture.kind === "method" ? receiverType(capture.node) : undefined;
      return { capture, isMember, parentCapture, receiver };
    }).sort((left, right) =>
      left.capture.node.startIndex - right.capture.node.startIndex || right.capture.node.endIndex - left.capture.node.endIndex || left.capture.name.localeCompare(right.capture.name));
    const facts: GoFact[] = [];
    const byNode = new Map<string, GoFact>();
    for (const item of preliminary) {
      const { capture, isMember, parentCapture, receiver } = item;
      const key = nodeKey(capture.node);
      const parentFact = parentCapture === undefined ? undefined : byNode.get(nodeKey(parentCapture.node));
      const parentQualifiedName = receiver ?? parentFact?.qualifiedName;
      const qualifiedName = parentQualifiedName === undefined ? capture.name : `${parentQualifiedName}.${capture.name}`;
      const start = capture.node.startPosition;
      const end = capture.node.endPosition;
      const location: Location = {
        column: start.column + 1, file, line: start.row + 1,
        endColumn: end.column + 1, endLine: end.row + 1,
      };
      const fact: GoFact = {
        entityKind: isMember ? "member" : "declaration", file, kind: capture.kind, location, name: capture.name, qualifiedName,
        ...(parentFact === undefined ? {} : { parentLocation: parentFact.location, parentQualifiedName: parentFact.qualifiedName }),
        ...(receiver === undefined ? {} : { parentQualifiedName: receiver }),
      };
      facts.push(fact);
      byNode.set(key, fact);
    }
    return { file, declarations: facts, ...(tree.rootNode.hasError ? { error: "tree-sitter-go recovered from parse errors; declarations may be incomplete" } : {}) };
  } finally {
    tree.delete();
  }
};

const collectQuery = (parser: GoParser): FactQuery<GoFileFacts> => ({
  key: goFactsKey,
  collect(context) {
    return context.sourceModules.flatMap(({ filePath }) => {
      const text = context.files.text(filePath);
      return text === undefined ? [] : [collectFile(parser, filePath, text)];
    });
  },
});

const normalise = (facts: readonly GoFileFacts[], universe: readonly string[]): ProviderOutput => {
  const entities: Entity[] = [];
  const relations: Relation[] = [];
  const limits: Limit[] = [];
  const limitFamilies = new Map<Limit, readonly string[]>();
  for (const file of universe) if (facts.some((item) => item.file === file)) entities.push(moduleEntity(file));
  const modules = new Map(entities.map((entity) => [entity.location.file, entity]));
  for (const { file, declarations, error } of facts) {
    if (error !== undefined) {
      const limit: Limit = { detail: error, kind: "parse-error", location: { file }, provider: "go" };
      limits.push(limit);
      limitFamilies.set(limit, ["declaration", "member"]);
    }
    const typeFacts = new Map<string, GoFact[]>();
    for (const fact of declarations) if (fact.kind === "type" && fact.parentLocation === undefined) {
      typeFacts.set(fact.name, [...(typeFacts.get(fact.name) ?? []), fact]);
    }
    for (const fact of declarations) {
      const entity: Entity = {
        ...(fact.entityKind === "member" ? { attrs: { qualifiedName: fact.qualifiedName } } : {}),
        certainty: "syntax", id: idOf("go", fact.entityKind, file, fact.qualifiedName, fact.location.line, fact.location.column),
        kind: fact.entityKind, location: fact.location, name: fact.name, provider: "go", qualifiedName: fact.qualifiedName, subkind: fact.kind,
      };
      entities.push(entity);
      const parent = fact.parentLocation !== undefined && fact.parentQualifiedName !== undefined
        ? declarations.find((candidate) => candidate.qualifiedName === fact.parentQualifiedName &&
          candidate.location.line === fact.parentLocation!.line && candidate.location.column === fact.parentLocation!.column)
        : fact.kind === "method" && typeFacts.get(fact.parentQualifiedName ?? "")?.length === 1 ? typeFacts.get(fact.parentQualifiedName!)![0] : undefined;
      const parentId = parent === undefined
        ? modules.get(file)!.id
        : idOf("go", parent.entityKind, file, parent.qualifiedName, parent.location.line, parent.location.column);
      relations.push({ certainty: "syntax", from: parentId, kind: "contains", location: fact.location, provider: "go", resolved: true, to: entity.id });
    }
  }
  return { collected: new Set(["module", "declaration", "member"]), entities, limitFamilies, limits, provider: "go", relations, universe };
};

export interface GoOptions {
  readonly parser: GoParser;
  /** Identity of both the WASM grammar and the packaged tags query; omitted keys disable store reuse. */
  readonly parserKey?: string;
  readonly globs?: readonly string[];
  readonly excludedDirectories?: readonly string[];
}

export const go = (options: GoOptions): EngineProvider => ({
  collect(files) {
    const globs = options.globs ?? defaultGlobs;
    const skip = options.excludedDirectories ?? excluded;
    const universe = universeOf(files, globs, skip);
    const sourceModules = universe.filter((filePath) => files.text(filePath) !== undefined)
      .map((filePath) => ({ filePath, kind: "production" as const }));
    const catalog = collectFactCatalog(contextFor(files, sourceModules), [collectQuery(options.parser)]);
    return { catalog, factKeys: [goFactsKey], output: normalise(catalog.read(goFactsKey), universe) };
  },
  ...(options.parserKey === undefined ? {} : { configKey: JSON.stringify({ excludedDirectories: options.excludedDirectories ?? excluded, globs: options.globs ?? defaultGlobs, name: "go", parserKey: options.parserKey, version: collectorVersion }) }),
  excludedDirectories: options.excludedDirectories ?? excluded,
  name: "go",
  sourceGlobs: options.globs ?? defaultGlobs,
  sources: (files) => universeOf(files, options.globs ?? defaultGlobs, options.excludedDirectories ?? excluded),
});

export { createGoParser } from "./syntax";
export type { GoParser } from "./syntax";
