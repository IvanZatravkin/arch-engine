"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __exportStar = (this && this.__exportStar) || function(m, exports) {
    for (var p in m) if (p !== "default" && !Object.prototype.hasOwnProperty.call(exports, p)) __createBinding(exports, m, p);
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.queryModel = void 0;
const source_globs_1 = require("../core/source-globs");
const querying_1 = require("../querying");
const rust_1 = require("../rust");
const open_1 = require("./open");
const normalise_rust_1 = require("./normalise-rust");
const normalise_source_tree_1 = require("./normalise-source-tree");
const store_1 = require("./store");
const languageOf = ({ modules }) => modules.length > 0 && modules.every(({ filePath }) => filePath.endsWith(".rs")) ? "rust" : "typescript";
const noTree = { classes: [], consumers: [], declarations: [], directories: [], exports: [], inheritance: [], modules: [], objectMaps: [] };
/**
 * Queries over the facts a model already holds. A family its config did not collect, such as symbol relations, answers
 * `not-collected`, and there is no file listing, so `repositoryFiles` does too.
 */
const queryModel = (model) => {
    const hasTree = model.facts.has(querying_1.sourceTreeFactsKey);
    const tree = hasTree ? model.facts.read(querying_1.sourceTreeFactsKey)[0] : noTree;
    const language = languageOf(tree);
    const normalised = (0, normalise_source_tree_1.normaliseSourceTree)(language, tree);
    const collectedOutput = language === "rust" && model.facts.has(rust_1.rustSyntaxFactsKey) ? (0, normalise_rust_1.addRustSyntax)(normalised, model.facts.read(rust_1.rustSyntaxFactsKey)) : normalised;
    const selected = model.facts.uncapturedSources === undefined ? undefined : new Set(model.facts.uncapturedSources);
    const missingSources = model.provenance.limits.filter(({ kind, path: file }) => kind !== "directory" &&
        (selected === undefined || selected.has(file)) &&
        (language === "rust" ? file.endsWith(".rs") : (0, source_globs_1.isSourceFile)(file))).map(({ path: file }) => file);
    const output = hasTree
        ? { ...collectedOutput, universe: [...new Set([...collectedOutput.universe, ...missingSources])] }
        : { ...collectedOutput, collected: new Set(), universe: [] };
    return (0, open_1.engineOver)(new store_1.Store([output], model.provenance), [model.facts]);
};
exports.queryModel = queryModel;
// Keep the collector-era modules reachable through the compatibility package subpath.
__exportStar(require("../core"), exports);
__exportStar(require("../querying"), exports);
__exportStar(require("../reporting"), exports);
__exportStar(require("../rust"), exports);
