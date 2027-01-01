import type { Snapshot } from "../snapshot";
export declare const archLensFolder: (filePath: string) => string | undefined;
export declare const archLensRelative: (folder: string) => string;
export declare const checkUnsafeGuideTarget: (root: string | undefined, folder: string, relative: string, snapshot: Snapshot) => string | undefined;
export declare const writeGuideAtomically: (root: string, folder: string, relative: string, expected: string | undefined, next: string) => void;
