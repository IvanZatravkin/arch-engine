import path from "node:path";

export const RUST_PARSER_ASSET = {
  file: "tree-sitter-rust.wasm",
  license: "MIT",
  package: "tree-sitter-rust",
  tag: "v0.24.2",
  version: "0.24.2",
} as const;

export const RUST_PARSER_GRAMMAR = {
  abiVersion: 15,
  copyright: "Copyright (c) 2017 Maxim Sokolov",
  sha256: "24c89bd9252255e4aebbcbd7d2d308bd92c86dd95a130fdc80efa49577b8d738",
} as const;

export const rustParserWasmPath = (): string => path.resolve(__dirname, RUST_PARSER_ASSET.file);
