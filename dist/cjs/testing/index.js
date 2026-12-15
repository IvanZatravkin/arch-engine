"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.withArchitectureFixture = void 0;
/** Purpose: Build generic temporary typed source trees for architecture tests, captured once into a snapshot. */
const node_fs_1 = __importDefault(require("node:fs"));
const node_os_1 = __importDefault(require("node:os"));
const node_path_1 = __importDefault(require("node:path"));
const querying_1 = require("../querying");
const snapshot_1 = require("../snapshot");
const fixtureConfig = {
    compilerOptions: {
        baseUrl: ".",
        jsx: "react-jsx",
        module: "ESNext",
        moduleResolution: "Bundler",
        paths: { "@/*": ["src/*"] },
        strict: true,
        target: "ES2022",
    },
    include: ["src/**/*", "architecture/**/*"],
};
const fixtureModuleKind = (filePath) => {
    if (/\.(?:test|spec)\.[jt]sx?$/u.test(filePath))
        return "test";
    if (/\.stories\.[jt]sx?$/u.test(filePath))
        return "story";
    if (/^src\/generated\//u.test(filePath))
        return "generated";
    return "production";
};
const withArchitectureFixture = (files, inspect, options = {}) => {
    const rootDirectory = node_fs_1.default.mkdtempSync(node_path_1.default.join(node_os_1.default.tmpdir(), "architecture-query-"));
    try {
        node_fs_1.default.writeFileSync(node_path_1.default.join(rootDirectory, "tsconfig.json"), JSON.stringify(fixtureConfig));
        for (const [filePath, source] of Object.entries(files)) {
            const absolutePath = node_path_1.default.join(rootDirectory, filePath);
            node_fs_1.default.mkdirSync(node_path_1.default.dirname(absolutePath), { recursive: true });
            node_fs_1.default.writeFileSync(absolutePath, source);
        }
        const sourceRoots = options.sourceRoots ?? ["src"];
        const sourceModules = Object.keys(files)
            .filter((filePath) => sourceRoots.some((root) => root === "." || filePath === root || filePath.startsWith(`${root}/`)))
            .map((filePath) => ({ filePath, kind: fixtureModuleKind(filePath) }))
            .sort((left, right) => left.filePath.localeCompare(right.filePath));
        const snapshot = new snapshot_1.SnapshotFileSystem((0, snapshot_1.captureDirectory)(rootDirectory, "fixture", { capture: () => true }), (0, snapshot_1.installedDependencyTypes)());
        return inspect({
            files: snapshot,
            includeSymbolRelations: true,
            layers: (options.layers ?? [{ name: "source", root: "src" }]).map((layer) => ({
                ...layer,
                root: node_path_1.default.join(snapshot.root, layer.root),
            })),
            project: (0, querying_1.loadQueryProject)(snapshot, "tsconfig.json", sourceModules),
            rootDirectory: snapshot.root,
            sourceModules,
            sourceRoots,
        });
    }
    finally {
        node_fs_1.default.rmSync(rootDirectory, { force: true, recursive: true });
    }
};
exports.withArchitectureFixture = withArchitectureFixture;
