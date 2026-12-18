/** Purpose: Initialize web-tree-sitter once, cache one parser and compiled query per language, and map load errors. */
import { createHash } from "node:crypto";
import { Language, Parser, Query } from "web-tree-sitter";

import { ProviderUnavailable } from "../engine/open";

import type { TreeSitterLanguageRuntime, TreeSitterLoadOptions, TreeSitterTableRow } from "./types";
import { grammarWasmPath } from "./wasm";

let initPromise: Promise<void> | undefined;
const runtimeCache = new Map<string, Promise<TreeSitterLanguageRuntime>>();

const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error);

const ensureInit = (): Promise<void> => {
  initPromise ??= Parser.init().catch((error: unknown) => {
    initPromise = undefined;
    throw error;
  });
  return initPromise;
};

export const clearTreeSitterRuntimeCache = (): void => {
  runtimeCache.clear();
};

const loadUncached = async (
  row: TreeSitterTableRow,
  wasmPath: string,
  grammarSha256: string,
  querySha256: string,
  options?: TreeSitterLoadOptions,
): Promise<TreeSitterLanguageRuntime> => {
  try {
    await (options?.init !== undefined ? options.init() : ensureInit());
  } catch (error) {
    throw new ProviderUnavailable(`Tree-sitter runtime initialization failed for ${row.language.displayName}: ${errorMessage(error)}`);
  }

  let language: Language;
  try {
    language = await (options?.loadLanguage !== undefined
      ? options.loadLanguage(wasmPath)
      : Language.load(options?.wasmBytes ?? wasmPath));
  } catch (error) {
    throw new ProviderUnavailable(`Could not load ${row.language.displayName} tree-sitter grammar from ${wasmPath}: ${errorMessage(error)}`);
  }

  const parser = options?.parser ?? new Parser();
  try {
    parser.setLanguage(language);
  } catch (error) {
    throw new ProviderUnavailable(`Incompatible ${row.language.displayName} tree-sitter grammar ABI: ${errorMessage(error)}`);
  }

  let query: Query;
  try {
    query = options?.compileQuery !== undefined ? options.compileQuery(language, row.query) : new Query(language, row.query);
  } catch (error) {
    throw new ProviderUnavailable(`Failed to compile ${row.language.displayName} tree-sitter query: ${errorMessage(error)}`);
  }

  return { grammarSha256, languageId: row.language.id, parser, query, querySha256 };
};

export const loadTreeSitterLanguage = (
  row: TreeSitterTableRow,
  options?: TreeSitterLoadOptions,
): Promise<TreeSitterLanguageRuntime> => {
  let wasmPath: string;
  try {
    wasmPath = options?.wasmPath ?? grammarWasmPath(row.language.id);
  } catch (error) {
    return Promise.reject(new ProviderUnavailable(`Missing ${row.language.displayName} tree-sitter grammar path: ${errorMessage(error)}`));
  }

  const querySha256 = createHash("sha256").update(row.query).digest("hex");
  const grammarSha256 = options?.grammarSha256 ?? row.language.grammar?.sha256 ?? "unknown";
  const cacheable = options?.parser === undefined && options?.init === undefined &&
    options?.compileQuery === undefined && options?.wasmBytes === undefined;
  const cacheKey = `${row.language.id}\0${wasmPath}\0${grammarSha256}\0${querySha256}`;

  if (!cacheable) return loadUncached(row, wasmPath, grammarSha256, querySha256, options);
  const existing = runtimeCache.get(cacheKey);
  if (existing !== undefined) return existing;

  const created = loadUncached(row, wasmPath, grammarSha256, querySha256, options).catch((error: unknown) => {
    runtimeCache.delete(cacheKey);
    throw error;
  });
  runtimeCache.set(cacheKey, created);
  return created;
};
