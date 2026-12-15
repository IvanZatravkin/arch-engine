/** Purpose: Present the fact catalog as a reusable, policy-free codebase model. */
import {
  ClassCollection,
  DirectoryCollection,
  EdgeCollection,
  FactCollection,
  ModuleCollection,
} from "./collections";
import { GraphRelations } from "./relations";

import { sourceTreeFactsKey } from "./index";

import type { FactCatalog, SourceTreeFacts } from "./index";

const oneTree = (catalog: FactCatalog): SourceTreeFacts => {
  const trees = catalog.read(sourceTreeFactsKey);
  if (!catalog.has(sourceTreeFactsKey)) return {
    classes: [], consumers: [], declarations: [], directories: [], exports: [], inheritance: [], modules: [], objectMaps: [],
  };
  if (trees.length !== 1) throw new Error("Source-tree query must produce exactly one fact set.");
  return trees[0];
};

export class CodebaseModel {
  readonly files: ModuleCollection;
  readonly classes: ClassCollection;
  readonly declarations: FactCollection<SourceTreeFacts["declarations"][number]>;
  readonly moduleEdges: EdgeCollection;
  readonly inheritance: FactCollection<SourceTreeFacts["inheritance"][number]>;
  readonly exports: FactCollection<SourceTreeFacts["exports"][number]>;
  readonly objectMaps: FactCollection<SourceTreeFacts["objectMaps"][number]>;
  readonly directories: DirectoryCollection;
  readonly graph: GraphRelations;

  readonly provenance: FactCatalog["provenance"];

  constructor(readonly facts: FactCatalog) {
    this.provenance = facts.provenance;
    const tree = oneTree(facts);
    this.files = new ModuleCollection(tree.modules);
    this.classes = new ClassCollection(tree.classes);
    this.declarations = new FactCollection(tree.declarations);
    this.moduleEdges = new EdgeCollection(tree.consumers);
    this.inheritance = new FactCollection(tree.inheritance);
    this.exports = new FactCollection(tree.exports);
    this.objectMaps = new FactCollection(tree.objectMaps);
    this.directories = new DirectoryCollection(tree.directories);
    this.graph = new GraphRelations(tree);
  }
}

export const createCodebaseModel = (catalog: FactCatalog): CodebaseModel => new CodebaseModel(catalog);
