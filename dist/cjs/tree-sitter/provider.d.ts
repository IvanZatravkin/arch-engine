import { type EngineProvider } from "../engine/open";
import { defineFactKey } from "../querying";
import type { TreeSitterFileFacts, TreeSitterProviderOptions, TreeSitterTableRow } from "./types";
export declare const treeSitterFactsKey: (factsKey: string) => ReturnType<typeof defineFactKey<TreeSitterFileFacts>>;
export declare const createTreeSitterProvider: (row: TreeSitterTableRow, options?: TreeSitterProviderOptions) => EngineProvider;
