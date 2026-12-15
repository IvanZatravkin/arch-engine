"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createCodebaseModel = exports.CodebaseModel = void 0;
/** Purpose: Present the fact catalog as a reusable, policy-free codebase model. */
const collections_1 = require("./collections");
const relations_1 = require("./relations");
const index_1 = require("./index");
const oneTree = (catalog) => {
    const trees = catalog.read(index_1.sourceTreeFactsKey);
    if (!catalog.has(index_1.sourceTreeFactsKey))
        return {
            classes: [], consumers: [], declarations: [], directories: [], exports: [], inheritance: [], modules: [], objectMaps: [],
        };
    if (trees.length !== 1)
        throw new Error("Source-tree query must produce exactly one fact set.");
    return trees[0];
};
class CodebaseModel {
    facts;
    files;
    classes;
    declarations;
    moduleEdges;
    inheritance;
    exports;
    objectMaps;
    directories;
    graph;
    provenance;
    constructor(facts) {
        this.facts = facts;
        this.provenance = facts.provenance;
        const tree = oneTree(facts);
        this.files = new collections_1.ModuleCollection(tree.modules);
        this.classes = new collections_1.ClassCollection(tree.classes);
        this.declarations = new collections_1.FactCollection(tree.declarations);
        this.moduleEdges = new collections_1.EdgeCollection(tree.consumers);
        this.inheritance = new collections_1.FactCollection(tree.inheritance);
        this.exports = new collections_1.FactCollection(tree.exports);
        this.objectMaps = new collections_1.FactCollection(tree.objectMaps);
        this.directories = new collections_1.DirectoryCollection(tree.directories);
        this.graph = new relations_1.GraphRelations(tree);
    }
}
exports.CodebaseModel = CodebaseModel;
const createCodebaseModel = (catalog) => new CodebaseModel(catalog);
exports.createCodebaseModel = createCodebaseModel;
