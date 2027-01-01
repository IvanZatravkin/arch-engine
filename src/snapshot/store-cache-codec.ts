/** Purpose: Read and write compressed binary store-cache payloads. */
import fs from "node:fs";
import v8 from "node:v8";
import zlib from "node:zlib";

const MAX_GUNZIP_BYTES = 2 * 1024 * 1024 * 1024;

/** Write the binary payload in a single compressed member. */
export const writeStoreCacheToGzipFile = (filePath: string, value: unknown): void => {
  fs.writeFileSync(filePath, zlib.gzipSync(v8.serialize(value), { level: 1 }));
};

/** Decompress and restore a binary store payload. */
export const readStoreCacheFromGzipBuffer = (compressed: Buffer): unknown =>
  v8.deserialize(zlib.gunzipSync(compressed, { maxOutputLength: MAX_GUNZIP_BYTES }));
