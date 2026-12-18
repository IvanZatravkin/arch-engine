/** Purpose: Resolve vendored tree-sitter WebAssembly grammar paths without touching disk APIs. */
import path from "node:path";

import { getLanguage } from "../languages";

export const grammarWasmPath = (languageId: string): string => {
  const entry = getLanguage(languageId);
  const file = entry?.collector === "tree-sitter" ? entry.grammar?.wasmFile : undefined;
  if (file === undefined) throw new Error(`No vendored tree-sitter WASM grammar is registered for "${languageId}".`);
  return path.resolve(__dirname, "grammars", file);
};
