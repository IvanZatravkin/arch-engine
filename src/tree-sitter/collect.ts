/** Purpose: Execute one compiled query per file and derive generic definition/site facts. */
import type { Node, QueryCapture } from "web-tree-sitter";

import type { Location } from "../engine/schema";
import { pythonExports } from "./python/exports";

import type {
  TreeSitterDefinitionFact, TreeSitterFact, TreeSitterFileFacts, TreeSitterLanguageRuntime,
  TreeSitterParentRef, TreeSitterSiteFact, TreeSitterTableRow,
} from "./types";

const CONTAINER_KINDS = new Set(["class", "module", "interface", "type"]);
const MEMBER_ONLY_KINDS = new Set(["method", "singleton-method", "field"]);

const spanKey = (node: Node): string => `${node.startIndex}:${node.endIndex}`;
const nodeKey = (node: Node): string => `${node.startIndex}:${node.endIndex}:${node.type}`;

const locationOf = (file: string, node: Node): Location => ({
  column: node.startPosition.column + 1,
  endColumn: node.endPosition.column + 1,
  endLine: node.endPosition.row + 1,
  file,
  line: node.startPosition.row + 1,
});

const cleanOwner = (text: string): string => text.replace(/^\*+/u, "").replace(/\[.*\]$/u, "").trim();

interface RawDefinition {
  readonly patternIndex: number;
  readonly rawKind: string;
  readonly name: string;
  readonly defNode: Node;
  readonly nameNode: Node;
  readonly ownerName?: string;
}

interface RawSite {
  readonly patternIndex: number;
  readonly subkind: "call" | "import" | "literal";
  readonly siteNode: Node;
  readonly name?: string;
  readonly text: string;
  readonly receiver?: string;
}

const findCapture = (captures: readonly QueryCapture[], name: string): QueryCapture | undefined =>
  captures.find((capture) => capture.name === name);

const parentRefOf = (node: Node | null, resolvedByNode: ReadonlyMap<string, TreeSitterDefinitionFact>): TreeSitterDefinitionFact | undefined => {
  let cursor = node?.parent ?? null;
  while (cursor !== null && cursor !== undefined) {
    const found = resolvedByNode.get(nodeKey(cursor));
    if (found !== undefined) return found;
    cursor = cursor.parent;
  }
  return undefined;
};

const toParentRef = (fact: TreeSitterDefinitionFact): TreeSitterParentRef => ({
  column: fact.location.column,
  entityKind: fact.entityKind,
  line: fact.location.line,
  qualifiedName: fact.qualifiedName,
});

const resolveDefinition = (
  raw: RawDefinition,
  parent: TreeSitterDefinitionFact | undefined,
  file: string,
  containerSeparator: "." | "::",
  packagePrefix?: string,
  pythonExport?: (name: string) => boolean,
): TreeSitterDefinitionFact => {
  const location = locationOf(file, raw.defNode);
  const isGo = packagePrefix !== undefined;
  const topLevelName = (name: string): string => packagePrefix === undefined ? name : `${packagePrefix}.${name}`;
  const withExported = (fact: TreeSitterDefinitionFact): TreeSitterDefinitionFact => {
    let exported: boolean | undefined;
    if (isGo) {
      exported = /^\p{Lu}/u.test(raw.name) &&
        (parent === undefined || CONTAINER_KINDS.has(parent.subkind) || parent.subkind === "field");
    } else if (pythonExport !== undefined) {
      exported = parent === undefined && pythonExport(raw.name);
    }
    return exported === undefined ? fact : { ...fact, exported };
  };
  if (raw.ownerName !== undefined) {
    const owner = cleanOwner(raw.ownerName);
    const subkind = raw.rawKind === "function" ? "method" : raw.rawKind;
    return withExported({
      entityKind: "member", kind: "definition", location, name: raw.name,
      ownerName: owner, qualifiedName: `${topLevelName(owner)}.${raw.name}`, subkind,
    });
  }
  if (parent === undefined) {
    return withExported({
      entityKind: MEMBER_ONLY_KINDS.has(raw.rawKind) ? "member" : "declaration",
      kind: "definition", location, name: raw.name, qualifiedName: topLevelName(raw.name), subkind: raw.rawKind,
    });
  }
  const parentIsContainer = CONTAINER_KINDS.has(parent.subkind);
  const childIsContainer = CONTAINER_KINDS.has(raw.rawKind);
  if (parentIsContainer) {
    if (childIsContainer || raw.rawKind === "constant" || raw.rawKind === "variable") {
      return withExported({
        entityKind: "declaration", kind: "definition", location, name: raw.name,
        parent: toParentRef(parent), qualifiedName: `${parent.qualifiedName}${containerSeparator}${raw.name}`,
        subkind: raw.rawKind,
      });
    }
    return withExported({
      entityKind: "member", kind: "definition", location, name: raw.name,
      parent: toParentRef(parent), qualifiedName: `${parent.qualifiedName}.${raw.name}`,
      subkind: raw.rawKind === "function" ? "method" : raw.rawKind,
    });
  }
  return withExported({
    entityKind: MEMBER_ONLY_KINDS.has(raw.rawKind) ? "member" : "declaration", kind: "definition", location, name: raw.name,
    parent: toParentRef(parent), qualifiedName: `${parent.qualifiedName}.${raw.name}`, subkind: raw.rawKind,
  });
};

export const collectTreeSitterFile = (
  row: TreeSitterTableRow,
  runtime: TreeSitterLanguageRuntime,
  file: string,
  source: string,
): TreeSitterFileFacts => {
  const tree = runtime.parser.parse(source);
  if (tree === null) {
    return { error: `${row.language.displayName} tree-sitter parser returned no syntax tree`, facts: [], file };
  }
  try {
    const isGo = row.language.id === "go";
    const isPython = row.language.id === "python";
    const packageClause = isGo ? tree.rootNode.namedChildren.find(({ type }) => type === "package_clause") : undefined;
    const packageName = packageClause?.childForFieldName("name")?.text ?? packageClause?.namedChildren[0]?.text;
    const directory = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "";
    const packagePrefix = isGo ? (directory || packageName) : undefined;
    const pythonExport = isPython ? pythonExports(tree.rootNode) : undefined;
    const rawDefs = new Map<string, RawDefinition>();
    const rawSites = new Map<string, RawSite>();
    const recordSite = (candidate: RawSite): void => {
      const key = `${candidate.subkind}:${spanKey(candidate.siteNode)}`;
      const existing = rawSites.get(key);
      if (existing === undefined || candidate.patternIndex < existing.patternIndex) rawSites.set(key, candidate);
    };

    for (const match of runtime.query.matches(tree.rootNode)) {
      const { captures, patternIndex } = match;
      const defCapture = captures.find(({ name }) => name.startsWith("definition."));
      const nameCapture = findCapture(captures, "name");
      if (defCapture !== undefined && nameCapture !== undefined) {
        if (isGo && defCapture.name === "definition.variable" && defCapture.node.type === "var_spec") {
          let parent = defCapture.node.parent;
          while (parent !== null && (parent.type === "var_declaration" || parent.type === "var_spec_list")) parent = parent.parent;
          if (parent?.type !== "source_file") continue;
        }
        const key = spanKey(nameCapture.node);
        const existing = rawDefs.get(key);
        if (existing === undefined || patternIndex < existing.patternIndex) {
          const ownerCapture = findCapture(captures, "owner");
          rawDefs.set(key, {
            defNode: defCapture.node, name: nameCapture.node.text, nameNode: nameCapture.node,
            ...(ownerCapture === undefined ? {} : { ownerName: ownerCapture.node.text }),
            patternIndex, rawKind: defCapture.name.slice("definition.".length),
          });
        }
        continue;
      }

      const importCapture = findCapture(captures, "import");
      if (importCapture !== undefined) {
        const sourceCapture = findCapture(captures, "import.source");
        recordSite({
          ...(sourceCapture === undefined ? {} : { name: sourceCapture.node.text }),
          patternIndex, siteNode: sourceCapture?.node ?? importCapture.node, subkind: "import",
          text: sourceCapture?.node.text ?? importCapture.node.text,
        });
        continue;
      }

      const callCapture = findCapture(captures, "reference.call");
      if (callCapture !== undefined) {
        const calleeCapture = findCapture(captures, "call.name");
        const receiverCapture = findCapture(captures, "call.receiver");
        const calleeName = calleeCapture?.node.text ?? "";
        const receiver = receiverCapture?.node.text;
        const text = calleeCapture === undefined
          ? callCapture.node.text
          : (receiver === undefined ? calleeName : `${receiver}.${calleeName}`);
        recordSite({
          name: calleeName, patternIndex, ...(receiver === undefined ? {} : { receiver }),
          siteNode: callCapture.node, subkind: "call",
          text,
        });
        continue;
      }

      const literalCapture = findCapture(captures, "literal");
      if (literalCapture !== undefined) {
        recordSite({ patternIndex, siteNode: literalCapture.node, subkind: "literal", text: literalCapture.node.text });
      }
    }

    const defByNode = new Map<string, RawDefinition>();
    for (const def of rawDefs.values()) {
      const key = nodeKey(def.defNode);
      if ((def.rawKind !== "field" || def.defNode.type !== "assignment") && !defByNode.has(key)) defByNode.set(key, def);
    }

    const orderedDefs = [...rawDefs.values()].sort((left, right) =>
      left.defNode.startIndex - right.defNode.startIndex ||
      right.defNode.endIndex - left.defNode.endIndex ||
      left.nameNode.startIndex - right.nameNode.startIndex ||
      left.name.localeCompare(right.name));

    const resolvedByNode = new Map<string, TreeSitterDefinitionFact>();
    const defFacts: TreeSitterDefinitionFact[] = [];
    for (const raw of orderedDefs) {
      let cursor = raw.defNode.parent;
      let parentFact: TreeSitterDefinitionFact | undefined;
      while (cursor !== null && cursor !== undefined) {
        const enclosing = defByNode.get(nodeKey(cursor));
        if (enclosing !== undefined) {
          parentFact = resolvedByNode.get(nodeKey(enclosing.defNode));
          if (parentFact !== undefined) break;
        }
        cursor = cursor.parent;
      }
      const validFieldParent = parentFact !== undefined &&
        (CONTAINER_KINDS.has(parentFact.subkind) || (raw.defNode.type !== "assignment" && parentFact.subkind === "field"));
      if (raw.rawKind === "field" && raw.ownerName === undefined && !validFieldParent) {
        continue;
      }
      const resolved = resolveDefinition(raw, parentFact, file, row.containerSeparator, packagePrefix,
        pythonExport);
      defFacts.push(resolved);
      const key = nodeKey(raw.defNode);
      if (!resolvedByNode.has(key)) resolvedByNode.set(key, resolved);
    }

    const siteFacts: TreeSitterSiteFact[] = [...rawSites.values()].map((site): TreeSitterSiteFact => {
      const parentFact = parentRefOf(site.siteNode, resolvedByNode);
      return {
        kind: "site", location: locationOf(file, site.siteNode),
        ...(site.name === undefined ? {} : { name: site.name }),
        ...(parentFact === undefined ? {} : { parent: toParentRef(parentFact) }),
        ...(site.receiver === undefined ? {} : { receiver: site.receiver }),
        subkind: site.subkind, text: site.text,
      };
    }).sort((left, right) =>
      left.location.line - right.location.line || left.location.column - right.location.column ||
      (left.location.endLine ?? 0) - (right.location.endLine ?? 0) ||
      (left.location.endColumn ?? 0) - (right.location.endColumn ?? 0) ||
      left.subkind.localeCompare(right.subkind) || left.text.localeCompare(right.text));

    const facts: TreeSitterFact[] = [...defFacts, ...siteFacts];
    return {
      facts, file,
      ...(isGo && packageName !== undefined ? { packageName } : {}),
      ...(row.resolver === undefined ? {} : { resolverData: row.resolver.extract(tree.rootNode, file, source) }),
      ...(tree.rootNode.hasError ? { error: `${row.language.displayName} tree-sitter parser recovered from syntax errors` } : {}),
    };
  } finally {
    tree.delete();
  }
};
