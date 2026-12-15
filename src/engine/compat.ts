/** Purpose: Let a rule that already holds a CodebaseModel ask the same queries, over the facts its config collected. */
import type { CodebaseModel, SourceTreeFacts } from "../querying";
import { isSourceFile } from "../core/source-globs";
import { sourceTreeFactsKey } from "../querying";
import { rustSyntaxFactsKey } from "../rust";

import { engineOver, type Engine } from "./open";
import { addRustSyntax } from "./normalise-rust";
import { normaliseSourceTree, type Language } from "./normalise-source-tree";
import { Store } from "./store";

const languageOf = ({ modules }: SourceTreeFacts): Language =>
  modules.length > 0 && modules.every(({ filePath }) => filePath.endsWith(".rs")) ? "rust" : "typescript";

const noTree: SourceTreeFacts = { classes: [], consumers: [], declarations: [], directories: [], exports: [], inheritance: [], modules: [], objectMaps: [] };

/**
 * Queries over the facts a model already holds. A family its config did not collect, such as symbol relations, answers
 * `not-collected`, and there is no file listing, so `repositoryFiles` does too.
 */
export const queryModel = (model: CodebaseModel): Engine => {
  const hasTree = model.facts.has(sourceTreeFactsKey);
  const tree = hasTree ? model.facts.read(sourceTreeFactsKey)[0] : noTree;
  const language = languageOf(tree);
  const normalised = normaliseSourceTree(language, tree);
  const collectedOutput = language === "rust" && model.facts.has(rustSyntaxFactsKey) ? addRustSyntax(normalised, model.facts.read(rustSyntaxFactsKey)) : normalised;
  const selected = model.facts.uncapturedSources === undefined ? undefined : new Set(model.facts.uncapturedSources);
  const missingSources = model.provenance.limits.filter(({ kind, path: file }) => kind !== "directory" &&
    (selected === undefined || selected.has(file)) &&
    (language === "rust" ? file.endsWith(".rs") : isSourceFile(file))).map(({ path: file }) => file);
  const output = hasTree
    ? { ...collectedOutput, universe: [...new Set([...collectedOutput.universe, ...missingSources])] }
    : { ...collectedOutput, collected: new Set<string>(), universe: [] };
  return engineOver(new Store([output], model.provenance), [model.facts]);
};

// Keep the collector-era modules reachable through the compatibility package subpath.
export * from "../core";
export * from "../querying";
export * from "../reporting";
export * from "../rust";
