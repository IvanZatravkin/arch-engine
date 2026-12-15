"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DirectoryCollection = exports.EdgeCollection = exports.ClassCollection = exports.ModuleCollection = exports.FactCollection = void 0;
/** Purpose: Provide small composable read-only collections for semantic facts. */
const index_1 = require("./index");
class FactCollection {
    items;
    constructor(items) {
        this.items = items;
    }
    get length() {
        return this.items.length;
    }
    at(index) {
        return this.items[index];
    }
    toArray() {
        return [...this.items];
    }
    filter(predicate) {
        return new FactCollection(this.items.filter(predicate));
    }
    map(mapper) {
        return new FactCollection(this.items.map(mapper));
    }
    find(predicate) {
        return this.items.find(predicate);
    }
    some(predicate) {
        return this.items.some(predicate);
    }
    every(predicate) {
        return this.items.every(predicate);
    }
    [Symbol.iterator]() {
        return this.items[Symbol.iterator]();
    }
}
exports.FactCollection = FactCollection;
class ModuleCollection extends FactCollection {
    production() {
        return new ModuleCollection(this.items.filter(({ kind }) => (0, index_1.isRuntimeModule)(kind)));
    }
    inDirectory(directory) {
        return new ModuleCollection(this.items.filter(({ filePath }) => filePath === directory || filePath.startsWith(`${directory}/`)));
    }
}
exports.ModuleCollection = ModuleCollection;
class ClassCollection extends FactCollection {
    concrete() {
        return new ClassCollection(this.items.filter(({ abstract }) => !abstract));
    }
    exported() {
        return new ClassCollection(this.items.filter(({ exported }) => exported));
    }
    inDirectory(directory) {
        return new ClassCollection(this.items.filter(({ filePath }) => filePath === directory || filePath.startsWith(`${directory}/`)));
    }
}
exports.ClassCollection = ClassCollection;
class EdgeCollection extends FactCollection {
    runtime() {
        return new EdgeCollection(this.items.filter(({ typeOnly }) => !typeOnly));
    }
    typeOnly() {
        return new EdgeCollection(this.items.filter(({ typeOnly }) => typeOnly));
    }
    from(filePath) {
        return new EdgeCollection(this.items.filter(({ consumer }) => consumer === filePath));
    }
    to(filePath) {
        return new EdgeCollection(this.items.filter(({ target }) => target === filePath));
    }
}
exports.EdgeCollection = EdgeCollection;
class DirectoryCollection extends FactCollection {
    under(directory) {
        return new DirectoryCollection(this.items.filter(({ directoryPath }) => directoryPath === directory || directoryPath.startsWith(`${directory}/`)));
    }
}
exports.DirectoryCollection = DirectoryCollection;
