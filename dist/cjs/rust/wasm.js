"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.rustParserWasmPath = exports.RUST_PARSER_ASSET = void 0;
const node_path_1 = __importDefault(require("node:path"));
exports.RUST_PARSER_ASSET = {
    file: "tree-sitter-rust.wasm",
    license: "MIT",
    package: "tree-sitter-rust",
    tag: "v0.24.2",
    version: "0.24.2",
};
const rustParserWasmPath = () => node_path_1.default.resolve(__dirname, exports.RUST_PARSER_ASSET.file);
exports.rustParserWasmPath = rustParserWasmPath;
