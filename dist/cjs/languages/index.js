"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.treeSitterLanguageEntries = exports.languageForPath = exports.knownLanguageIds = exports.getLanguage = exports.allSourceExtensions = exports.RUST_GRAMMAR_ASSET = exports.RUBY_GRAMMAR_ASSET = exports.PYTHON_GRAMMAR_ASSET = exports.LANGUAGE_REGISTRY = exports.GO_GRAMMAR_ASSET = void 0;
/** Purpose: Public entry point for the single source-language registry and grammar metadata. */
var registry_1 = require("./registry");
Object.defineProperty(exports, "GO_GRAMMAR_ASSET", { enumerable: true, get: function () { return registry_1.GO_GRAMMAR_ASSET; } });
Object.defineProperty(exports, "LANGUAGE_REGISTRY", { enumerable: true, get: function () { return registry_1.LANGUAGE_REGISTRY; } });
Object.defineProperty(exports, "PYTHON_GRAMMAR_ASSET", { enumerable: true, get: function () { return registry_1.PYTHON_GRAMMAR_ASSET; } });
Object.defineProperty(exports, "RUBY_GRAMMAR_ASSET", { enumerable: true, get: function () { return registry_1.RUBY_GRAMMAR_ASSET; } });
Object.defineProperty(exports, "RUST_GRAMMAR_ASSET", { enumerable: true, get: function () { return registry_1.RUST_GRAMMAR_ASSET; } });
Object.defineProperty(exports, "allSourceExtensions", { enumerable: true, get: function () { return registry_1.allSourceExtensions; } });
Object.defineProperty(exports, "getLanguage", { enumerable: true, get: function () { return registry_1.getLanguage; } });
Object.defineProperty(exports, "knownLanguageIds", { enumerable: true, get: function () { return registry_1.knownLanguageIds; } });
Object.defineProperty(exports, "languageForPath", { enumerable: true, get: function () { return registry_1.languageForPath; } });
Object.defineProperty(exports, "treeSitterLanguageEntries", { enumerable: true, get: function () { return registry_1.treeSitterLanguageEntries; } });
