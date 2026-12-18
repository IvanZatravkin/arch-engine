import type { DiscoverPythonRoots, FindOutOfRootHint, PyModuleTarget, PyPathIndex } from "./types";
export declare const createPythonPathIndex: (files: Readonly<Record<string, string>>) => PyPathIndex;
export declare const discoverPythonRoots: DiscoverPythonRoots;
export declare const findOutOfRootHint: FindOutOfRootHint;
export declare const resolvePythonModulePath: (dots: number, modulePath: string, fromFile: string, files: Readonly<Record<string, string>>, roots: readonly string[], pathIndex?: PyPathIndex) => PyModuleTarget;
