import type { ProviderOutput } from "../engine/store";
import type { TreeSitterFileFacts, TreeSitterScopeResolver } from "./types";
export declare const normaliseTreeSitter: (provider: string, fileFacts: readonly TreeSitterFileFacts[], universe: readonly string[], files: Readonly<Record<string, string>>, resolver?: TreeSitterScopeResolver) => ProviderOutput;
