"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.createPythonParser = exports.python = exports.pythonFactsKey = exports.PYTHON_PARSER_ASSET = void 0;
/** Purpose: Collect Python declarations and class members from captured source. */
const node_path_1 = __importDefault(require("node:path"));
const source_globs_1 = require("../core/source-globs");
const querying_1 = require("../querying");
const schema_1 = require("../engine/schema");
exports.PYTHON_PARSER_ASSET = {
    package: "tree-sitter-python",
    version: "0.25.0",
    license: "MIT",
    files: ["tree-sitter-python.wasm", "queries/tags.scm"],
};
exports.pythonFactsKey = (0, querying_1.defineFactKey)("python-symbols");
const defaultGlobs = ["**/*.py"];
const excluded = ["dist", "target"];
const collectorVersion = "u9-python-v1";
const contextFor = (files, sourceModules) => ({
    files, layers: [], project: undefined, rootDirectory: files.root, sourceModules, sourceRoots: ["."],
});
const universeOf = (files, globs, skip) => {
    const patterns = globs.map(source_globs_1.globRegex);
    return [...new Set([...files.listFiles(), ...files.provenance.limits.map(({ path: file }) => file)])]
        .filter((file) => patterns.some((pattern) => pattern.test(file)) &&
        !skip.some((directory) => file === directory || file.startsWith(`${directory}/`)) &&
        !(0, source_globs_1.isExcludedDirectory)(node_path_1.default.posix.dirname(file), skip)).sort();
};
const moduleEntity = (file) => ({
    certainty: "syntax", id: (0, schema_1.idOf)("python", "module", file, "<module>", 1, 1), kind: "module",
    location: { column: 1, file, line: 1 }, name: node_path_1.default.posix.basename(file), provider: "python", qualifiedName: file, subkind: "source",
});
const collectFile = (parser, file, source) => {
    const tree = parser.parse(source);
    if (tree === null)
        return { file, declarations: [], error: "tree-sitter-python returned no syntax tree" };
    try {
        const captures = parser.definitions(tree.rootNode);
        const keyOf = (node) => `${node.startIndex}:${node.endIndex}:${node.type}`;
        const firstByNode = new Map();
        const distinct = new Map();
        for (const capture of captures) {
            const key = `${keyOf(capture.node)}:${capture.kind}:${capture.name}`;
            if (!distinct.has(key))
                distinct.set(key, capture);
            firstByNode.set(keyOf(capture.node), capture);
        }
        const qnames = new Map();
        const factsByNode = new Map();
        const facts = [];
        const ordered = [...distinct.values()].sort((left, right) => left.node.startIndex - right.node.startIndex || right.node.endIndex - left.node.endIndex || left.name.localeCompare(right.name));
        for (const capture of ordered) {
            let parent = capture.node.parent;
            let parentCapture;
            while (parent !== null && parent !== undefined) {
                parentCapture = firstByNode.get(keyOf(parent));
                if (parentCapture !== undefined)
                    break;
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
            const location = {
                column: start.column + 1, file, line: start.row + 1,
                endColumn: end.column + 1, endLine: end.row + 1,
            };
            const entityKind = member ? "member" : "declaration";
            const fact = { entityKind, file, kind, location, name: capture.name, qualifiedName,
                ...(parentFact === undefined ? {} : { parentId: (0, schema_1.idOf)("python", parentFact.entityKind, file, parentFact.qualifiedName, parentFact.location.line, parentFact.location.column) }),
            };
            facts.push(fact);
            qnames.set(keyOf(capture.node), qualifiedName);
            factsByNode.set(keyOf(capture.node), fact);
        }
        return { file, declarations: facts, ...(tree.rootNode.hasError ? { error: "tree-sitter-python recovered from parse errors; declarations may be incomplete" } : {}) };
    }
    finally {
        tree.delete();
    }
};
const collectQuery = (parser) => ({
    key: exports.pythonFactsKey,
    collect(context) {
        return context.sourceModules.flatMap(({ filePath }) => {
            const text = context.files.text(filePath);
            return text === undefined ? [] : [collectFile(parser, filePath, text)];
        });
    },
});
const normalise = (facts, universe) => {
    const entities = [];
    const relations = [];
    const limits = [];
    const limitFamilies = new Map();
    for (const file of universe)
        if (facts.some((item) => item.file === file))
            entities.push(moduleEntity(file));
    const modules = new Map(entities.map((entity) => [entity.location.file, entity]));
    for (const { file, declarations, error } of facts) {
        if (error !== undefined) {
            const limit = { detail: error, kind: "parse-error", location: { file }, provider: "python" };
            limits.push(limit);
            limitFamilies.set(limit, ["declaration", "member"]);
        }
        for (const fact of declarations) {
            const entity = {
                ...(fact.entityKind === "member" ? { attrs: { qualifiedName: fact.qualifiedName } } : {}),
                certainty: "syntax", id: (0, schema_1.idOf)("python", fact.entityKind, file, fact.qualifiedName, fact.location.line, fact.location.column),
                kind: fact.entityKind, location: fact.location, name: fact.name, provider: "python", qualifiedName: fact.qualifiedName, subkind: fact.kind,
            };
            entities.push(entity);
            relations.push({ certainty: "syntax", from: fact.parentId ?? modules.get(file).id, kind: "contains", location: fact.location, provider: "python", resolved: true, to: entity.id });
        }
    }
    return { collected: new Set(["module", "declaration", "member"]), entities, limitFamilies, limits, provider: "python", relations, universe };
};
const python = (options) => ({
    collect(files) {
        const globs = options.globs ?? defaultGlobs;
        const skip = options.excludedDirectories ?? excluded;
        const universe = universeOf(files, globs, skip);
        const sourceModules = universe.filter((filePath) => files.text(filePath) !== undefined)
            .map((filePath) => ({ filePath, kind: "production" }));
        const catalog = (0, querying_1.collectFactCatalog)(contextFor(files, sourceModules), [collectQuery(options.parser)]);
        return { catalog, factKeys: [exports.pythonFactsKey], output: normalise(catalog.read(exports.pythonFactsKey), universe) };
    },
    ...(options.parserKey === undefined ? {} : { configKey: JSON.stringify({ excludedDirectories: options.excludedDirectories ?? excluded, globs: options.globs ?? defaultGlobs, name: "python", parserKey: options.parserKey, version: collectorVersion }) }),
    excludedDirectories: options.excludedDirectories ?? excluded,
    name: "python",
    sourceGlobs: options.globs ?? defaultGlobs,
    sources: (files) => universeOf(files, options.globs ?? defaultGlobs, options.excludedDirectories ?? excluded),
});
exports.python = python;
var syntax_1 = require("./syntax");
Object.defineProperty(exports, "createPythonParser", { enumerable: true, get: function () { return syntax_1.createPythonParser; } });
