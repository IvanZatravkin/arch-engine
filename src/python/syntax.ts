/** Purpose: Adapt an initialized Python tree-sitter parser and its packaged tags query. */
import { Query, type Node, type Parser, type Tree } from "web-tree-sitter";

const FIELD_QUERY = "(class_definition body: (block (expression_statement (assignment left: (identifier) @name) @definition.field)))";

export interface PythonDefinitionCapture {
  readonly kind: string;
  readonly name: string;
  readonly node: Node;
}

export interface PythonParser {
  parse(source: string): Tree | null;
  definitions(root: Node): readonly PythonDefinitionCapture[];
}

/** The host supplies the packaged `queries/tags.scm`; collectors never read parser assets from disk. */
export const createPythonParser = (parser: Parser, tagsQuery: string): PythonParser => {
  if (parser.language === null) throw new Error("Python parser needs an initialized tree-sitter language.");
  const query = new Query(parser.language, `${tagsQuery}\n${FIELD_QUERY}`);
  return {
    definitions(root) {
      const definitions: PythonDefinitionCapture[] = [];
      for (const match of query.matches(root)) {
        const def = match.captures.find(({ name }) => name.startsWith("definition."));
        if (def === undefined) continue;
        for (const captured of match.captures) {
          if (captured.name === "name") definitions.push({ kind: def.name.slice("definition.".length), name: captured.node.text, node: def.node });
        }
      }
      return definitions;
    },
    parse: (source) => parser.parse(source),
  };
};
