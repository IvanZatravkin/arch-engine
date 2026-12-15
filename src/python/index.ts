/** Purpose: Collect Python declarations and class members from captured source. */
import path from "node:path";

import { globRegex, isExcludedDirectory } from "../core/source-globs";
import { collectFactCatalog, defineFactKey, type FactQuery, type QueryContext } from "../querying";
import type { SnapshotFileSystem } from "../snapshot";
import { idOf, type Entity, type Limit, type Location, type Relation } from "../engine/schema";
import type { EngineProvider } from "../engine/open";
import type { ProviderOutput } from "../engine/store";

import { type PythonDefinitionCapture, type PythonParser } from "./syntax";

export const PYTHON_PARSER_ASSET = {
  package: "tree-sitter-python",
  version: "0.25.0",
  license: "MIT",
  files: ["tree-sitter-python.wasm", "queries/tags.scm"],
} as const;

export interface PythonFact {
  readonly file: string;
  readonly name: string;
  readonly qualifiedName: string;
  readonly kind: string;
  readonly entityKind: "declaration" | "member";
  readonly location: Location;
  readonly parentId?: string;
}

export interface PythonFileFacts {
  readonly file: string;
  readonly declarations: readonly PythonFact[];
  readonly error?: string;
}

export const pythonFactsKey = defineFactKey<PythonFileFacts>("python-symbols");

const defaultGlobs = ["**/*.py"];
const excluded = ["dist", "target"];
const collectorVersion = "u9-python-v1";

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
  certainty: "syntax", id: idOf("python", "module", file, "<module>", 1, 1), kind: "module",
  location: { column: 1, file, line: 1 }, name: path.posix.basename(file), provider: "python", qualifiedName: file, subkind: "source",
});

const collectFile = (parser: PythonParser, file: string, source: string): PythonFileFacts => {
  const tree = parser.parse(source);
  if (tree === null) return { file, declarations: [], error: "tree-sitter-python returned no syntax tree" };
  try {
    const captures = parser.definitions(tree.rootNode);
    const keyOf = (node: PythonDefinitionCapture["node"]) => `${node.startIndex}:${node.endIndex}:${node.type}`;
    const firstByNode = new Map<string, PythonDefinitionCapture>();
    const distinct = new Map<string, PythonDefinitionCapture>();
    for (const capture of captures) {
      const key = `${keyOf(capture.node)}:${capture.kind}:${capture.name}`;
      if (!distinct.has(key)) distinct.set(key, capture);
      firstByNode.set(keyOf(capture.node), capture);
    }
    const qnames = new Map<string, string>();
    const factsByNode = new Map<string, PythonFact>();
    const facts: PythonFact[] = [];
    const ordered = [...distinct.values()].sort((left, right) =>
      left.node.startIndex - right.node.startIndex || right.node.endIndex - left.node.endIndex || left.name.localeCompare(right.name));
    for (const capture of ordered) {
      let parent = capture.node.parent;
      let parentCapture: PythonDefinitionCapture | undefined;
      while (parent !== null && parent !== undefined) {
        parentCapture = firstByNode.get(keyOf(parent));
        if (parentCapture !== undefined) break;
        parent = parent.parent;
      }
      const parentIsClass = parentCapture?.node.type === "class_definition";
      const member = capture.kind === "field" || (capture.kind === "function" && parentIsClass);
      const kind = capture.kind === "field" ? "field" : member ? "method" : capture.kind;
      const parentKey = parentCapture === undefined ? undefined : keyOf(parentCapture.node);
      const parentFact = parentKey === undefined ? undefined : factsByNode.get(parentKey);
      const parentName = parentKey === undefined ? undefined : qnames.get(parentKey);
      const qualifiedName = parentName === undefined ? capture.name : `${parentName}.${capture.name}`;
      const start = capture.node.startPosition;
      const end = capture.node.endPosition;
      const location: Location = {
        column: start.column + 1, file, line: start.row + 1,
        endColumn: end.column + 1, endLine: end.row + 1,
      };
      const entityKind = member ? "member" : "declaration";
      const fact: PythonFact = { entityKind, file, kind, location, name: capture.name, qualifiedName,
        ...(parentFact === undefined ? {} : { parentId: idOf("python", parentFact.entityKind, file, parentFact.qualifiedName, parentFact.location.line, parentFact.location.column) }),
      };
      facts.push(fact);
      qnames.set(keyOf(capture.node), qualifiedName);
      factsByNode.set(keyOf(capture.node), fact);
    }
    return { file, declarations: facts, ...(tree.rootNode.hasError ? { error: "tree-sitter-python recovered from parse errors; declarations may be incomplete" } : {}) };
  } finally {
    tree.delete();
  }
};

const collectQuery = (parser: PythonParser): FactQuery<PythonFileFacts> => ({
  key: pythonFactsKey,
  collect(context) {
    return context.sourceModules.flatMap(({ filePath }) => {
      const text = context.files.text(filePath);
      return text === undefined ? [] : [collectFile(parser, filePath, text)];
    });
  },
});

const normalise = (facts: readonly PythonFileFacts[], universe: readonly string[]): ProviderOutput => {
  const entities: Entity[] = [];
  const relations: Relation[] = [];
  const limits: Limit[] = [];
  const limitFamilies = new Map<Limit, readonly string[]>();
  for (const file of universe) if (facts.some((item) => item.file === file)) entities.push(moduleEntity(file));
  const modules = new Map(entities.map((entity) => [entity.location.file, entity]));
  for (const { file, declarations, error } of facts) {
    if (error !== undefined) {
      const limit: Limit = { detail: error, kind: "parse-error", location: { file }, provider: "python" };
      limits.push(limit);
      limitFamilies.set(limit, ["declaration", "member"]);
    }
    for (const fact of declarations) {
      const entity: Entity = {
        ...(fact.entityKind === "member" ? { attrs: { qualifiedName: fact.qualifiedName } } : {}),
        certainty: "syntax", id: idOf("python", fact.entityKind, file, fact.qualifiedName, fact.location.line, fact.location.column),
        kind: fact.entityKind, location: fact.location, name: fact.name, provider: "python", qualifiedName: fact.qualifiedName, subkind: fact.kind,
      };
      entities.push(entity);
      relations.push({ certainty: "syntax", from: fact.parentId ?? modules.get(file)!.id, kind: "contains", location: fact.location, provider: "python", resolved: true, to: entity.id });
    }
  }
  return { collected: new Set(["module", "declaration", "member"]), entities, limitFamilies, limits, provider: "python", relations, universe };
};

export interface PythonOptions {
  readonly parser: PythonParser;
  /** Identity of both the WASM grammar and the packaged tags query; omitted keys disable store reuse. */
  readonly parserKey?: string;
  readonly globs?: readonly string[];
  readonly excludedDirectories?: readonly string[];
}

export const python = (options: PythonOptions): EngineProvider => ({
  collect(files) {
    const globs = options.globs ?? defaultGlobs;
    const skip = options.excludedDirectories ?? excluded;
    const universe = universeOf(files, globs, skip);
    const sourceModules = universe.filter((filePath) => files.text(filePath) !== undefined)
      .map((filePath) => ({ filePath, kind: "production" as const }));
    const catalog = collectFactCatalog(contextFor(files, sourceModules), [collectQuery(options.parser)]);
    return { catalog, factKeys: [pythonFactsKey], output: normalise(catalog.read(pythonFactsKey), universe) };
  },
  ...(options.parserKey === undefined ? {} : { configKey: JSON.stringify({ excludedDirectories: options.excludedDirectories ?? excluded, globs: options.globs ?? defaultGlobs, name: "python", parserKey: options.parserKey, version: collectorVersion }) }),
  excludedDirectories: options.excludedDirectories ?? excluded,
  name: "python",
  sourceGlobs: options.globs ?? defaultGlobs,
  sources: (files) => universeOf(files, options.globs ?? defaultGlobs, options.excludedDirectories ?? excluded),
});

export { createPythonParser } from "./syntax";
export type { PythonParser } from "./syntax";
