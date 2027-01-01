"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.withFixtureDirectory = exports.openFixtureDirectory = void 0;
/** Purpose: Keep on-disk fixture inputs alive until their synchronous or asynchronous reader has finished. */
const node_fs_1 = __importDefault(require("node:fs"));
const node_os_1 = __importDefault(require("node:os"));
const node_path_1 = __importDefault(require("node:path"));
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
const openFixtureDirectory = (files) => {
    const rootDirectory = node_fs_1.default.mkdtempSync(node_path_1.default.join(node_os_1.default.tmpdir(), "architecture-query-"));
    const close = () => node_fs_1.default.rmSync(rootDirectory, { force: true, recursive: true });
    try {
        node_fs_1.default.writeFileSync(node_path_1.default.join(rootDirectory, "tsconfig.json"), JSON.stringify(fixtureConfig));
        for (const [filePath, source] of Object.entries(files)) {
            const absolutePath = node_path_1.default.join(rootDirectory, filePath);
            node_fs_1.default.mkdirSync(node_path_1.default.dirname(absolutePath), { recursive: true });
            node_fs_1.default.writeFileSync(absolutePath, source);
        }
        return { rootDirectory, close };
    }
    catch (error) {
        close();
        throw error;
    }
};
exports.openFixtureDirectory = openFixtureDirectory;
/** CLI tests use the real directory without borrowing a synchronous compiler session across await. */
const withFixtureDirectory = async (files, inspect) => {
    const { rootDirectory, close } = (0, exports.openFixtureDirectory)(files);
    try {
        return await inspect({ rootDirectory });
    }
    finally {
        close();
    }
};
exports.withFixtureDirectory = withFixtureDirectory;
