"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RUBY_TREE_SITTER_TABLE = exports.PYTHON_TREE_SITTER_TABLE = exports.GO_TREE_SITTER_TABLE = exports.getTreeSitterTable = exports.TREE_SITTER_TABLES = void 0;
const go_1 = require("./go");
const python_1 = require("./python");
const ruby_1 = require("./ruby");
exports.TREE_SITTER_TABLES = {
    go: go_1.GO_TREE_SITTER_TABLE,
    python: python_1.PYTHON_TREE_SITTER_TABLE,
    ruby: ruby_1.RUBY_TREE_SITTER_TABLE,
};
const getTreeSitterTable = (id) => exports.TREE_SITTER_TABLES[id];
exports.getTreeSitterTable = getTreeSitterTable;
var go_2 = require("./go");
Object.defineProperty(exports, "GO_TREE_SITTER_TABLE", { enumerable: true, get: function () { return go_2.GO_TREE_SITTER_TABLE; } });
var python_2 = require("./python");
Object.defineProperty(exports, "PYTHON_TREE_SITTER_TABLE", { enumerable: true, get: function () { return python_2.PYTHON_TREE_SITTER_TABLE; } });
var ruby_2 = require("./ruby");
Object.defineProperty(exports, "RUBY_TREE_SITTER_TABLE", { enumerable: true, get: function () { return ruby_2.RUBY_TREE_SITTER_TABLE; } });
