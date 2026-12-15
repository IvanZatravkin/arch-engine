"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createPythonParser = void 0;
/** Purpose: Adapt an initialized Python tree-sitter parser and its packaged tags query. */
const web_tree_sitter_1 = require("web-tree-sitter");
const FIELD_QUERY = "(class_definition body: (block (expression_statement (assignment left: (identifier) @name) @definition.field)))";
/** The host supplies the packaged `queries/tags.scm`; collectors never read parser assets from disk. */
const createPythonParser = (parser, tagsQuery) => {
    if (parser.language === null)
        throw new Error("Python parser needs an initialized tree-sitter language.");
    const query = new web_tree_sitter_1.Query(parser.language, `${tagsQuery}\n${FIELD_QUERY}`);
    return {
        definitions(root) {
            const definitions = [];
            for (const match of query.matches(root)) {
                const def = match.captures.find(({ name }) => name.startsWith("definition."));
                if (def === undefined)
                    continue;
                for (const captured of match.captures) {
                    if (captured.name === "name")
                        definitions.push({ kind: def.name.slice("definition.".length), name: captured.node.text, node: def.node });
                }
            }
            return definitions;
        },
        parse: (source) => parser.parse(source),
    };
};
exports.createPythonParser = createPythonParser;
