"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.readStoreCacheFromGzipBuffer = exports.writeStoreCacheToGzipFile = void 0;
/** Purpose: Read and write compressed binary store-cache payloads. */
const node_fs_1 = __importDefault(require("node:fs"));
const node_v8_1 = __importDefault(require("node:v8"));
const node_zlib_1 = __importDefault(require("node:zlib"));
const MAX_GUNZIP_BYTES = 2 * 1024 * 1024 * 1024;
/** Write the binary payload in a single compressed member. */
const writeStoreCacheToGzipFile = (filePath, value) => {
    node_fs_1.default.writeFileSync(filePath, node_zlib_1.default.gzipSync(node_v8_1.default.serialize(value), { level: 1 }));
};
exports.writeStoreCacheToGzipFile = writeStoreCacheToGzipFile;
/** Decompress and restore a binary store payload. */
const readStoreCacheFromGzipBuffer = (compressed) => node_v8_1.default.deserialize(node_zlib_1.default.gunzipSync(compressed, { maxOutputLength: MAX_GUNZIP_BYTES }));
exports.readStoreCacheFromGzipBuffer = readStoreCacheFromGzipBuffer;
