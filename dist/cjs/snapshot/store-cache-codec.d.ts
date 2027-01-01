/** Write the binary payload in a single compressed member. */
export declare const writeStoreCacheToGzipFile: (filePath: string, value: unknown) => void;
/** Decompress and restore a binary store payload. */
export declare const readStoreCacheFromGzipBuffer: (compressed: Buffer) => unknown;
