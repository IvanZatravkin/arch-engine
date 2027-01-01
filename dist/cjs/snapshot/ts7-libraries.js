"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.loadTs7Libraries = void 0;
const node_crypto_1 = require("node:crypto");
const node_fs_1 = __importDefault(require("node:fs"));
const node_module_1 = require("node:module");
const node_path_1 = __importDefault(require("node:path"));
const version = "7.1.2";
const nativeName = `@typescript/typescript-${process.platform}-${process.arch}`;
const virtualRoot = "/__arch_engine_ts7__/lib";
const defaultLibPath = `${virtualRoot}/lib.d.ts`;
let installed;
const assertPackage = (file, name) => {
    const manifest = JSON.parse(node_fs_1.default.readFileSync(file, "utf8"));
    if (manifest.name !== name || manifest.version !== version) {
        throw new Error(`Expected ${name}@${version}, found ${manifest.name}@${manifest.version}.`);
    }
};
const nativeDirectory = () => {
    const client = require.resolve("typescript7/package.json");
    assertPackage(client, "typescript");
    // The optional binary is a dependency of the compiler, independent of the analysed workspace.
    const native = (0, node_module_1.createRequire)(client).resolve(`${nativeName}/package.json`);
    assertPackage(native, nativeName);
    return node_path_1.default.join(node_path_1.default.dirname(native), "lib");
};
const producerIdentity = (executable, libraries) => {
    const hash = (0, node_crypto_1.createHash)("sha256");
    try {
        hash.update(node_fs_1.default.readFileSync(executable));
    }
    catch {
        // An execute-only compiler can still serve queries, but its output cannot be cached.
        return undefined;
    }
    for (const [file, content] of libraries)
        hash.update(JSON.stringify([file, content]));
    return `typescript/${version}:${nativeName}/${version}:sha256/${hash.digest("hex")}`;
};
const readLibraries = () => {
    const dir = nativeDirectory();
    const executable = node_path_1.default.join(dir, process.platform === "win32" ? "tsc.exe" : "tsc");
    if (!node_fs_1.default.statSync(executable).isFile())
        throw new Error("Missing TypeScript executable.");
    const libraries = new Map();
    for (const file of node_fs_1.default.readdirSync(dir).sort()) {
        if (!/^lib(?:\.[\w-]+)*\.d\.ts$/.test(file))
            continue;
        libraries.set(`${virtualRoot}/${file}`, node_fs_1.default.readFileSync(node_path_1.default.join(dir, file), "utf8"));
    }
    if (!libraries.has(defaultLibPath))
        throw new Error("Missing lib.d.ts.");
    return { executable, libraries, defaultLibPath, identity: producerIdentity(executable, libraries) };
};
/** Only the engine's pinned compiler distribution can supply default library bytes. */
const loadTs7Libraries = () => {
    try {
        installed ??= readLibraries();
    }
    catch (cause) {
        throw new Error(`Cannot load TypeScript ${version}. Install its optional dependency ${nativeName}@${version} with its libraries.`, { cause });
    }
    return { ...installed, libraries: new Map(installed.libraries) };
};
exports.loadTs7Libraries = loadTs7Libraries;
