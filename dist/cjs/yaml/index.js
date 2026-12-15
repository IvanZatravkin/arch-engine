"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.yaml = exports.yamlFactsKey = exports.YAML_PARSER_ASSET = void 0;
/** Purpose: Collect explicit YAML keys and sequence paths from captured document syntax. */
const node_path_1 = __importDefault(require("node:path"));
const yaml_1 = require("yaml");
const source_globs_1 = require("../core/source-globs");
const querying_1 = require("../querying");
const cache_1 = require("../engine/cache");
const schema_1 = require("../engine/schema");
exports.YAML_PARSER_ASSET = { package: "yaml", version: "2.9.1", license: "ISC" };
exports.yamlFactsKey = (0, querying_1.defineFactKey)("yaml-paths");
const defaultGlobs = ["**/*.yaml", "**/*.yml"];
const excluded = ["dist", "target"];
const collectorVersion = "u9-yaml-v1";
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
const collectFile = (file, source) => {
    const lineCounter = new yaml_1.LineCounter();
    try {
        const documents = (0, yaml_1.parseAllDocuments)(source, { lineCounter, merge: false, schema: "core" });
        const declarations = [];
        const unknownPaths = [];
        const location = (start, end) => {
            const from = lineCounter.linePos(start);
            let endOffset = end;
            if (endOffset > start && source[endOffset - 1] === "\n")
                endOffset -= 1;
            if (endOffset > start && source[endOffset - 1] === "\r")
                endOffset -= 1;
            const to = lineCounter.linePos(endOffset);
            return { column: from.col, file, line: from.line, endColumn: to.col, endLine: to.line };
        };
        const rangeOf = (node) => {
            if (node === null || typeof node !== "object")
                return undefined;
            const range = node.range;
            return range ?? undefined;
        };
        const addUnknown = (node, detail) => {
            const range = rangeOf(node);
            unknownPaths.push({ ...(range === undefined ? {} : { line: lineCounter.linePos(range[0]).line }), detail });
        };
        const walk = (node, prefix, parentId) => {
            if ((0, yaml_1.isAlias)(node)) {
                addUnknown(node, `YAML alias at ${file} is not expanded`);
                return;
            }
            if ((0, yaml_1.isMap)(node)) {
                for (const pair of node.items) {
                    if (!(0, yaml_1.isPair)(pair) || !(0, yaml_1.isScalar)(pair.key) || pair.key.range === null || pair.key.range === undefined) {
                        addUnknown(pair, "complex YAML key and its value are not collected");
                        continue;
                    }
                    const key = String(pair.key.value);
                    if (key === "<<") {
                        addUnknown(pair.key, "YAML merge key and its merged paths are not collected");
                        continue;
                    }
                    if (key.includes(".")) {
                        addUnknown(pair.key, `dotted YAML key '${key}' and its nested paths are not collected`);
                        continue;
                    }
                    const qualifiedName = prefix.length === 0 ? key : `${prefix}.${key}`;
                    const valueRange = rangeOf(pair.value);
                    const end = valueRange?.[1] ?? pair.key.range[1];
                    const itemLocation = location(pair.key.range[0], end);
                    const fact = {
                        file, kind: "yaml-key", location: itemLocation, name: key, qualifiedName,
                    };
                    const id = (0, schema_1.idOf)("yaml", "declaration", file, qualifiedName, itemLocation.line, itemLocation.column);
                    declarations.push({ ...fact, parentId });
                    walk(pair.value, qualifiedName, id);
                }
            }
            else if ((0, yaml_1.isSeq)(node)) {
                node.items.forEach((item, index) => {
                    const range = rangeOf(item);
                    if (range === undefined) {
                        addUnknown(item, "YAML sequence item has no source range");
                        return;
                    }
                    const segment = String(index);
                    const qualifiedName = prefix.length === 0 ? segment : `${prefix}.${segment}`;
                    const itemLocation = location(range[0], range[1]);
                    const id = (0, schema_1.idOf)("yaml", "declaration", file, qualifiedName, itemLocation.line, itemLocation.column);
                    declarations.push({ file, kind: "yaml-item", location: itemLocation, name: segment, parentId, qualifiedName });
                    walk(item, qualifiedName, id);
                });
            }
        };
        const moduleId = (0, schema_1.idOf)("yaml", "module", file, "<module>", 1, 1);
        if (documents[0] !== undefined)
            walk(documents[0].contents, "", moduleId);
        const errors = documents.flatMap(({ errors: parseErrors }) => parseErrors.map((error) => error.message));
        if (documents.length > 1)
            errors.push("multiple YAML documents are not collected beyond the first document");
        return { declarations, errors, file, unknownPaths };
    }
    catch (error) {
        return { declarations: [], errors: [`YAML parser failed: ${error.message}`], file, unknownPaths: [] };
    }
};
const collectQuery = {
    key: exports.yamlFactsKey,
    collect(context) {
        return context.sourceModules.flatMap(({ filePath }) => {
            const text = context.files.text(filePath);
            return text === undefined ? [] : [collectFile(filePath, text)];
        });
    },
};
const moduleEntity = (file) => ({
    certainty: "syntax", id: (0, schema_1.idOf)("yaml", "module", file, "<module>", 1, 1), kind: "module",
    location: { column: 1, file, line: 1 }, name: node_path_1.default.posix.basename(file), provider: "yaml", qualifiedName: file, subkind: "source",
});
const normalise = (facts, universe) => {
    const entities = [];
    const relations = [];
    const limits = [];
    const limitFamilies = new Map();
    for (const { file, declarations, errors, unknownPaths } of facts) {
        entities.push(moduleEntity(file));
        const module = entities.at(-1);
        for (const detail of errors) {
            const limit = { detail, kind: "parse-error", location: { file }, provider: "yaml" };
            limits.push(limit);
            limitFamilies.set(limit, ["declaration"]);
        }
        for (const unknown of unknownPaths) {
            const limit = { detail: unknown.detail, kind: "not-collected", location: { file, ...(unknown.line === undefined ? {} : { line: unknown.line }) }, provider: "yaml" };
            limits.push(limit);
            limitFamilies.set(limit, ["declaration"]);
        }
        for (const fact of declarations) {
            const entity = {
                certainty: "syntax", id: (0, schema_1.idOf)("yaml", "declaration", file, fact.qualifiedName, fact.location.line, fact.location.column),
                kind: "declaration", location: fact.location, name: fact.name, provider: "yaml", qualifiedName: fact.qualifiedName, subkind: fact.kind,
            };
            entities.push(entity);
            relations.push({ certainty: "syntax", from: fact.parentId ?? module.id, kind: "contains", location: fact.location, provider: "yaml", resolved: true, to: entity.id });
        }
    }
    return { collected: new Set(["module", "declaration"]), entities, limitFamilies, limits, provider: "yaml", relations, universe };
};
const yaml = (options = {}) => {
    const globs = options.globs ?? defaultGlobs;
    const skip = options.excludedDirectories ?? excluded;
    return {
        collect(files) {
            const sourceModules = [...new Set(globs.flatMap((glob) => (0, source_globs_1.filesForPattern)(files, glob, skip)))].sort()
                .map((filePath) => ({ filePath, kind: "production" }));
            const catalog = (0, querying_1.collectFactCatalog)(contextFor(files, sourceModules), [collectQuery]);
            const universe = universeOf(files, globs, skip);
            return { catalog, factKeys: [exports.yamlFactsKey], output: normalise(catalog.read(exports.yamlFactsKey), universe) };
        },
        configKey: (0, cache_1.canonicalConfigKey)({
            excludedDirectories: skip, globs, name: "yaml", parser: exports.YAML_PARSER_ASSET.version, version: collectorVersion,
        }),
        excludedDirectories: skip,
        name: "yaml",
        sourceGlobs: globs,
        sources: (files) => universeOf(files, globs, skip),
    };
};
exports.yaml = yaml;
