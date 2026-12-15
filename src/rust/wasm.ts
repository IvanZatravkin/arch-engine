import path from "node:path";

export const RUST_PARSER_ASSET = {
  file: "tree-sitter-rust.wasm",
  license: "MIT",
  package: "tree-sitter-rust",
  tag: "v0.24.2",
  version: "0.24.2",
} as const;

export const rustParserWasmPath = (): string => path.resolve(__dirname, RUST_PARSER_ASSET.file);
