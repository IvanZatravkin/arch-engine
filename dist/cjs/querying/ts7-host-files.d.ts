import { type FileSystemCallbacks } from "typescript7/fs";
import { type RawCompilerOptions } from "typescript7/sync";
import type { Ts7HostInput } from "./ts7-host";
export declare const capturedBytes: ({ files, supportPaths, declarationPaths, sourceModules }: Ts7HostInput, libraries: ReadonlyMap<string, string>) => ReadonlyMap<string, string>;
/** Config parsing is an API operation outside a program snapshot and needs its own closed host. */
export declare const closedFileSystem: (bytes: ReadonlyMap<string, string>) => FileSystemCallbacks;
/** noLib prevents implicit OS library reads. Include the pinned transitive references as explicit roots. */
export declare const libraryRoots: (options: RawCompilerOptions, libraries: ReadonlyMap<string, string>, defaultLibPath: string) => string[];
