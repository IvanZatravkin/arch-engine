"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.withArchitectureFixture = void 0;
/** Purpose: Build generic temporary typed source trees for architecture tests, captured once into a snapshot. */
const node_path_1 = __importDefault(require("node:path"));
const ts7_session_1 = require("../querying/ts7-session");
const snapshot_1 = require("../snapshot");
const fixture_directory_1 = require("./fixture-directory");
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
    const { rootDirectory, close } = (0, fixture_directory_1.openFixtureDirectory)(files);
    try {
        const sourceRoots = options.sourceRoots ?? ["src"];
        const sourceModules = Object.keys(files)
            .filter((filePath) => /\.[cm]?[jt]sx?$/iu.test(filePath))
            .filter((filePath) => sourceRoots.some((root) => root === "." || filePath === root || filePath.startsWith(`${root}/`)))
            .map((filePath) => ({ filePath, kind: fixtureModuleKind(filePath) }))
            .sort((left, right) => left.filePath.localeCompare(right.filePath));
        const snapshot = new snapshot_1.SnapshotFileSystem((0, snapshot_1.captureDirectory)(rootDirectory, "fixture", { capture: () => true }), (0, snapshot_1.installedDependencyTypes)());
        const context = {
            files: snapshot,
            includeSymbolRelations: true,
            layers: (options.layers ?? [{ name: "source", root: "src" }]).map((layer) => ({
                ...layer,
                root: node_path_1.default.join(snapshot.root, layer.root),
            })),
            rootDirectory: snapshot.root,
            sourceModules,
            sourceRoots,
        };
        return (0, ts7_session_1.withQuerySession)({
            files: snapshot, sourceModules,
            tsconfig: "tsconfig.json", review: false, supportPaths: options.supportPaths ?? [], declarationPaths: [],
            compilerOptions: options.compilerOptions,
        }, (session) => inspect({ ...context, session }));
    }
    finally {
        close();
    }
};
exports.withArchitectureFixture = withArchitectureFixture;
