"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.GraphRelations = exports.isWithin = void 0;
/** Purpose: Expose directory and module graph relations without project policy. */
const node_path_1 = __importDefault(require("node:path"));
const ancestorsOf = (directory) => {
    if (directory === "" || directory === ".")
        return [];
    const result = [];
    let parent = node_path_1.default.posix.dirname(directory);
    while (parent !== ".") {
        result.push(parent);
        parent = node_path_1.default.posix.dirname(parent);
    }
    result.push(".");
    return result;
};
const isWithin = (pathName, directory) => directory === "." || pathName === directory || pathName.startsWith(`${directory}/`);
exports.isWithin = isWithin;
class GraphRelations {
    directories;
    edges;
    constructor(tree) {
        this.directories = new Map(tree.directories.map((directory) => [directory.directoryPath, directory]));
        this.edges = tree.consumers;
    }
    stronglyConnectedComponents(edges = this.edges) {
        const vertices = [...new Set(edges.flatMap(({ consumer, target }) => [consumer, target]))].sort();
        const outgoing = new Map();
        for (const edge of edges)
            outgoing.set(edge.consumer, [...(outgoing.get(edge.consumer) ?? []), edge]);
        const index = new Map();
        const low = new Map();
        const stack = [];
        const onStack = new Set();
        const components = [];
        let next = 0;
        const visit = (vertex) => {
            index.set(vertex, next);
            low.set(vertex, next);
            next += 1;
            stack.push(vertex);
            onStack.add(vertex);
            for (const edge of outgoing.get(vertex) ?? []) {
                if (!index.has(edge.target)) {
                    visit(edge.target);
                    low.set(vertex, Math.min(low.get(vertex) ?? 0, low.get(edge.target) ?? 0));
                }
                else if (onStack.has(edge.target)) {
                    low.set(vertex, Math.min(low.get(vertex) ?? 0, index.get(edge.target) ?? 0));
                }
            }
            if (low.get(vertex) !== index.get(vertex))
                return;
            const component = [];
            let member = "";
            while (member !== vertex) {
                member = stack.pop() ?? vertex;
                onStack.delete(member);
                component.push(member);
            }
            components.push(component.sort());
        };
        for (const vertex of vertices)
            if (!index.has(vertex))
                visit(vertex);
        return components
            .filter((modules) => modules.length > 1 || edges.some(({ consumer, target }) => consumer === modules[0] && target === modules[0]))
            .sort((left, right) => (left[0] ?? "").localeCompare(right[0] ?? ""))
            .map((modules) => ({
            modules,
            witness: edges.filter(({ consumer, target }) => modules.includes(consumer) && modules.includes(target)).sort((left, right) => `${left.consumer}:${left.target}:${left.line}`.localeCompare(`${right.consumer}:${right.target}:${right.line}`)).slice(0, modules.length),
        }));
    }
    children(directory) {
        return this.directories.get(directory)?.childDirectories ?? [];
    }
    parent(directory) {
        if (directory === "" || directory === ".")
            return undefined;
        const parent = node_path_1.default.posix.dirname(directory);
        return !this.directories.has(parent) ? undefined : parent;
    }
    ancestors(directory) {
        return ancestorsOf(directory).filter((candidate) => this.directories.has(candidate));
    }
    descendants(directory) {
        return [...this.directories.keys()]
            .filter((candidate) => candidate !== directory && (0, exports.isWithin)(candidate, directory))
            .sort();
    }
    siblings(directory) {
        const parent = this.parent(directory);
        return parent === undefined ? [] : this.children(parent).filter((candidate) => candidate !== directory);
    }
    commonAncestor(left, right) {
        const leftParts = left === "." ? [] : left.split("/");
        const rightParts = right === "." ? [] : right.split("/");
        const length = Math.min(leftParts.length, rightParts.length);
        let index = 0;
        while (index < length && leftParts[index] === rightParts[index])
            index += 1;
        const candidate = index === 0 ? "." : leftParts.slice(0, index).join("/");
        return this.directories.has(candidate) ? candidate : undefined;
    }
    dependencies(filePath, includeTypeOnly = true) {
        return this.targets(this.edges.filter(({ consumer, typeOnly }) => consumer === filePath && (includeTypeOnly || !typeOnly)));
    }
    dependents(filePath, includeTypeOnly = true) {
        return this.sources(this.edges.filter(({ target, typeOnly }) => target === filePath && (includeTypeOnly || !typeOnly)));
    }
    reachable(filePath, direction = "dependencies") {
        const visited = new Set();
        const pending = [filePath];
        while (pending.length > 0) {
            const current = pending.shift();
            if (current === undefined)
                continue;
            const next = direction === "dependencies" ? this.dependencies(current) : this.dependents(current);
            for (const target of next) {
                if (visited.has(target))
                    continue;
                visited.add(target);
                pending.push(target);
            }
        }
        return [...visited].sort();
    }
    targets(edges) {
        return [...new Set(edges.map(({ target }) => target))];
    }
    sources(edges) {
        return [...new Set(edges.map(({ consumer }) => consumer))];
    }
}
exports.GraphRelations = GraphRelations;
