/** Write `value` as standard gzipped JSON in bounded chunks so large payloads never build one >512 MiB string. */
export declare const writeJsonToGzipFile: (filePath: string, value: unknown) => void;
/** Decompress and parse a gzipped JSON buffer, chunking arrays when the JSON exceeds V8's fast string threshold. */
export declare const readJsonFromGzipBuffer: (compressed: Buffer) => unknown;
