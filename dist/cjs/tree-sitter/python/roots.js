"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.resolvePythonModulePath = exports.findOutOfRootHint = exports.discoverPythonRoots = exports.createPythonPathIndex = void 0;
const join = (...parts) => parts.filter(Boolean).join("/");
const createPythonPathIndex = (files) => {
    const sortedPaths = Object.keys(files).sort();
    const pythonDirectories = new Set();
    for (const file of sortedPaths) {
        if (!file.endsWith(".py"))
            continue;
        pythonDirectories.add("");
        let directory = "";
        for (const segment of file.split("/").slice(0, -1)) {
            directory = join(directory, segment);
            pythonDirectories.add(directory);
        }
    }
    return { files: new Set(sortedPaths), pythonDirectories, sortedPaths };
};
exports.createPythonPathIndex = createPythonPathIndex;
const targetAt = (path, index) => {
    const initFile = join(path, "__init__.py");
    if (index.files.has(initFile))
        return { kind: "module", file: initFile, isPackage: true };
    const moduleFile = path === "" ? "" : `${path}.py`;
    if (moduleFile !== "" && index.files.has(moduleFile)) {
        return { kind: "module", file: moduleFile, isPackage: false };
    }
    if (index.pythonDirectories.has(path))
        return { kind: "namespace", dir: path };
    return undefined;
};
const targetUnderRoot = (root, segments, pathIndex) => {
    let path = root;
    if (segments.length === 0)
        return targetAt(path, pathIndex);
    for (const [segmentIndex, segment] of segments.entries()) {
        path = join(path, segment);
        const target = targetAt(path, pathIndex);
        if (target === undefined || (segmentIndex < segments.length - 1 && target.kind === "module" && !target.isPackage)) {
            return undefined;
        }
        if (segmentIndex === segments.length - 1)
            return target;
    }
    return undefined;
};
const discoverPythonRoots = (files) => [
    "",
    ...(Object.keys(files).some((file) => file.startsWith("src/")) ? ["src"] : []),
];
exports.discoverPythonRoots = discoverPythonRoots;
const findOutOfRootHint = (headName, files, roots, pathIndex) => {
    const sortedPaths = pathIndex?.sortedPaths ?? (0, exports.createPythonPathIndex)(files).sortedPaths;
    return sortedPaths.find((file) => {
        const parts = file.split("/");
        const candidate = file.endsWith(`/${headName}.py`) || (file.endsWith(".py") && parts.includes(headName));
        if (!candidate)
            return false;
        return !roots.some((root) => {
            const prefix = join(root, headName);
            return file === `${prefix}.py` || file.startsWith(`${prefix}/`);
        });
    });
};
exports.findOutOfRootHint = findOutOfRootHint;
const scriptFolderFor = (file, pathIndex) => {
    const segments = file.split("/").slice(0, -1);
    for (let length = segments.length; length >= 0; length -= 1) {
        if (pathIndex.files.has(join(segments.slice(0, length).join("/"), "__init__.py")))
            return undefined;
    }
    return segments.join("/");
};
const resolvePythonModulePath = (dots, modulePath, fromFile, files, roots, pathIndex = (0, exports.createPythonPathIndex)(files)) => {
    const moduleSegments = modulePath.split(".").filter(Boolean);
    if (dots > 0) {
        const base = fromFile.split("/").slice(0, -1);
        for (let level = 1; level < dots; level += 1) {
            if (base.length === 0)
                return { kind: "unresolved", detail: "relative import escapes repository root" };
            base.pop();
        }
        const target = targetUnderRoot("", [...base, ...moduleSegments], pathIndex);
        return target ?? { kind: "unresolved", detail: `relative import '${modulePath}' from '${fromFile}' was not found` };
    }
    const scriptFolder = scriptFolderFor(fromFile, pathIndex);
    const absoluteRoots = [...new Set([...roots, ...(scriptFolder === undefined ? [] : [scriptFolder])])];
    const matches = absoluteRoots.flatMap((root) => {
        const target = targetUnderRoot(root, moduleSegments, pathIndex);
        if (target === undefined)
            return [];
        return [root === scriptFolder && (target.kind === "module" || target.kind === "namespace")
                ? { ...target, rootKind: "script-folder" } : target];
    });
    if (matches.length === 1)
        return matches[0];
    if (matches.length > 1) {
        return {
            kind: "ambiguous", candidateCount: matches.length,
            detail: `module '${modulePath}' matches ${matches.length} roots`,
        };
    }
    const head = moduleSegments[0] ?? modulePath;
    const hint = (0, exports.findOutOfRootHint)(head, files, absoluteRoots, pathIndex);
    if (hint !== undefined) {
        const rootNames = absoluteRoots.map((root) => root || ".").join(", ");
        return { kind: "unresolved", detail: `module '${head}' exists at '${hint}' outside roots [${rootNames}]` };
    }
    return { kind: "external", specifier: modulePath };
};
exports.resolvePythonModulePath = resolvePythonModulePath;
