"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.createGoParser = exports.go = exports.goFactsKey = exports.GO_PARSER_ASSET = void 0;
/** Purpose: Collect Go declarations, methods and named struct fields from captured source. */
const node_path_1 = __importDefault(require("node:path"));
const source_globs_1 = require("../core/source-globs");
const querying_1 = require("../querying");
const schema_1 = require("../engine/schema");
exports.GO_PARSER_ASSET = {
    package: "tree-sitter-go",
    version: "0.25.0",
    license: "MIT",
    files: ["tree-sitter-go.wasm", "queries/tags.scm"],
};
exports.goFactsKey = (0, querying_1.defineFactKey)("go-symbols");
const defaultGlobs = ["**/*.go"];
const excluded = ["dist", "target"];
const collectorVersion = "u9-go-v1";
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
    certainty: "syntax", id: (0, schema_1.idOf)("go", "module", file, "<module>", 1, 1), kind: "module",
    location: { column: 1, file, line: 1 }, name: node_path_1.default.posix.basename(file), provider: "go", qualifiedName: file, subkind: "source",
});
const nodeKey = (node) => `${node.startIndex}:${node.endIndex}:${node.type}`;
const receiverType = (node) => {
    const receiver = node.childForFieldName("receiver");
    if (receiver === null)
        return undefined;
    const pending = [...receiver.namedChildren];
    while (pending.length > 0) {
        const current = pending.shift();
        if (current.type === "type_identifier")
            return current.text;
        pending.unshift(...current.namedChildren);
    }
    return undefined;
};
const collectFile = (parser, file, source) => {
    const tree = parser.parse(source);
    if (tree === null)
        return { file, declarations: [], error: "tree-sitter-go returned no syntax tree" };
    try {
        const captures = parser.definitions(tree.rootNode);
        const unique = new Map();
        for (const capture of captures)
            unique.set(`${nodeKey(capture.node)}:${capture.kind}:${capture.name}`, capture);
        const firstByNode = new Map();
        for (const capture of unique.values())
            firstByNode.set(nodeKey(capture.node), capture);
        const preliminary = [...unique.values()].map((capture) => {
            const isMember = capture.kind === "method" || capture.kind === "field";
            let parent = capture.node.parent;
            let parentCapture;
            while (parent !== null && parent !== undefined) {
                parentCapture = firstByNode.get(nodeKey(parent));
                if (parentCapture !== undefined)
                    break;
                parent = parent.parent;
            }
            const receiver = capture.kind === "method" ? receiverType(capture.node) : undefined;
            return { capture, isMember, parentCapture, receiver };
        }).sort((left, right) => left.capture.node.startIndex - right.capture.node.startIndex || right.capture.node.endIndex - left.capture.node.endIndex || left.capture.name.localeCompare(right.capture.name));
        const facts = [];
        const byNode = new Map();
        for (const item of preliminary) {
            const { capture, isMember, parentCapture, receiver } = item;
            const key = nodeKey(capture.node);
            const parentFact = parentCapture === undefined ? undefined : byNode.get(nodeKey(parentCapture.node));
            const parentQualifiedName = receiver ?? parentFact?.qualifiedName;
            const qualifiedName = parentQualifiedName === undefined ? capture.name : `${parentQualifiedName}.${capture.name}`;
            const start = capture.node.startPosition;
            const end = capture.node.endPosition;
            const location = {
                column: start.column + 1, file, line: start.row + 1,
                endColumn: end.column + 1, endLine: end.row + 1,
            };
            const fact = {
                entityKind: isMember ? "member" : "declaration", file, kind: capture.kind, location, name: capture.name, qualifiedName,
                ...(parentFact === undefined ? {} : { parentLocation: parentFact.location, parentQualifiedName: parentFact.qualifiedName }),
                ...(receiver === undefined ? {} : { parentQualifiedName: receiver }),
            };
            facts.push(fact);
            byNode.set(key, fact);
        }
        return { file, declarations: facts, ...(tree.rootNode.hasError ? { error: "tree-sitter-go recovered from parse errors; declarations may be incomplete" } : {}) };
    }
    finally {
        tree.delete();
    }
};
const collectQuery = (parser) => ({
    key: exports.goFactsKey,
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
            const limit = { detail: error, kind: "parse-error", location: { file }, provider: "go" };
            limits.push(limit);
            limitFamilies.set(limit, ["declaration", "member"]);
        }
        const typeFacts = new Map();
        for (const fact of declarations)
            if (fact.kind === "type" && fact.parentLocation === undefined) {
                typeFacts.set(fact.name, [...(typeFacts.get(fact.name) ?? []), fact]);
            }
        for (const fact of declarations) {
            const entity = {
                ...(fact.entityKind === "member" ? { attrs: { qualifiedName: fact.qualifiedName } } : {}),
                certainty: "syntax", id: (0, schema_1.idOf)("go", fact.entityKind, file, fact.qualifiedName, fact.location.line, fact.location.column),
                kind: fact.entityKind, location: fact.location, name: fact.name, provider: "go", qualifiedName: fact.qualifiedName, subkind: fact.kind,
            };
            entities.push(entity);
            const parent = fact.parentLocation !== undefined && fact.parentQualifiedName !== undefined
                ? declarations.find((candidate) => candidate.qualifiedName === fact.parentQualifiedName &&
                    candidate.location.line === fact.parentLocation.line && candidate.location.column === fact.parentLocation.column)
                : fact.kind === "method" && typeFacts.get(fact.parentQualifiedName ?? "")?.length === 1 ? typeFacts.get(fact.parentQualifiedName)[0] : undefined;
            const parentId = parent === undefined
                ? modules.get(file).id
                : (0, schema_1.idOf)("go", parent.entityKind, file, parent.qualifiedName, parent.location.line, parent.location.column);
            relations.push({ certainty: "syntax", from: parentId, kind: "contains", location: fact.location, provider: "go", resolved: true, to: entity.id });
        }
    }
    return { collected: new Set(["module", "declaration", "member"]), entities, limitFamilies, limits, provider: "go", relations, universe };
};
const go = (options) => ({
    collect(files) {
        const globs = options.globs ?? defaultGlobs;
        const skip = options.excludedDirectories ?? excluded;
        const universe = universeOf(files, globs, skip);
        const sourceModules = universe.filter((filePath) => files.text(filePath) !== undefined)
            .map((filePath) => ({ filePath, kind: "production" }));
        const catalog = (0, querying_1.collectFactCatalog)(contextFor(files, sourceModules), [collectQuery(options.parser)]);
        return { catalog, factKeys: [exports.goFactsKey], output: normalise(catalog.read(exports.goFactsKey), universe) };
    },
    ...(options.parserKey === undefined ? {} : { configKey: JSON.stringify({ excludedDirectories: options.excludedDirectories ?? excluded, globs: options.globs ?? defaultGlobs, name: "go", parserKey: options.parserKey, version: collectorVersion }) }),
    excludedDirectories: options.excludedDirectories ?? excluded,
    name: "go",
    sourceGlobs: options.globs ?? defaultGlobs,
    sources: (files) => universeOf(files, options.globs ?? defaultGlobs, options.excludedDirectories ?? excluded),
});
exports.go = go;
var syntax_1 = require("./syntax");
Object.defineProperty(exports, "createGoParser", { enumerable: true, get: function () { return syntax_1.createGoParser; } });
