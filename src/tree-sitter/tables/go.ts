/** Purpose: Self-contained tree-sitter query table for Go declarations, members, imports, calls, and literals. */
import { getLanguage } from "../../languages";
import type { TreeSitterTableRow } from "../types";

const GO_QUERY = `
(function_declaration
  name: (identifier) @name) @definition.function

(method_declaration
  receiver: (parameter_list
    (parameter_declaration
      type: (_) @owner))
  name: (field_identifier) @name) @definition.method

(type_spec
  name: (type_identifier) @name
  type: (interface_type)) @definition.interface

(type_spec
  name: (type_identifier) @name) @definition.type

(type_alias
  name: (type_identifier) @name) @definition.type

(field_declaration
  name: (field_identifier) @name) @definition.field

(interface_type
  (method_elem
    name: (field_identifier) @name) @definition.method)

(const_spec
  name: (identifier) @name) @definition.constant

(var_spec
  name: (identifier) @name) @definition.variable

(import_spec
  path: [
    (interpreted_string_literal (interpreted_string_literal_content) @import.source)
    (raw_string_literal (raw_string_literal_content) @import.source)
  ]) @import

(call_expression
  function: (selector_expression
    operand: (_) @call.receiver
    field: (field_identifier) @call.name)) @reference.call

(call_expression
  function: (identifier) @call.name) @reference.call

; Named call patterns precede the fallback so indexed/anonymous calls still emit a call site with empty name.
(call_expression) @reference.call

(interpreted_string_literal) @literal

(raw_string_literal) @literal
`;

export const GO_TREE_SITTER_TABLE: TreeSitterTableRow = {
  containerSeparator: ".",
  factsKey: "go-symbols",
  language: getLanguage("go")!,
  query: GO_QUERY,
};
