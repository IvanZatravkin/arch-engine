/** Purpose: Collect ordinary and imports-only edges without invoking the review projector. */
import type { Node, SourceFile } from "typescript7/ast";

import type { QueryContext } from "./index";
import type { ConsumerEdgeFact, SourceModuleFact, SourceTreeFacts, UnresolvedImportFact } from "./source-tree-facts";
import { projectModules } from "./ts7-evidence/modules";
import { requireQuerySession } from "./ts7-session";
import type { ModuleObservation } from "./typescript-evidence";

export interface ModuleObservationCollection {
  readonly observations: readonly ModuleObservation[];
  readonly consumers: readonly ConsumerEdgeFact[];
  readonly externalImports: NonNullable<SourceTreeFacts["externalImports"]>;
  readonly inputErrors: NonNullable<SourceTreeFacts["inputErrors"]>;
  readonly unresolvedImports: readonly UnresolvedImportFact[];
  readonly shadowedRequires: ReadonlySet<string>;
}

export function collectModuleObservations(
  context: QueryContext,
  modules: readonly Pick<SourceModuleFact, "absolutePath" | "filePath">[],
  sourceFiles: ReadonlyMap<string, SourceFile>,
): ModuleObservationCollection {
  const session = requireQuerySession(context);
  const nodes: Node[] = [];
  const visit = (node: Node) => {
    nodes.push(node);
    node.forEachChild(visit);
  };
  const sources = modules.map(({ absolutePath, filePath }) => {
    const source = sourceFiles.get(absolutePath);
    if (!source) throw new Error(`Checked source is not loaded: ${filePath}`);
    visit(source);
    return source;
  });
  return projectModules(session, context, { nodes, sources });
}
