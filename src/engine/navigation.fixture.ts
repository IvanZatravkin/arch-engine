/** Purpose: Open the frozen navigation fixture the engine tests share: TypeScript and Rust over one snapshot. */
import fs from "node:fs";
import path from "node:path";

import { Language, Parser } from "web-tree-sitter";

import { captureDirectory, type Snapshot } from "../snapshot";

import { openEngine, rust, rustParserWasmPath, typescript, type Engine, type Entity } from "./index";
import type { RustParser } from "../rust";

export const fixtureDirectory = path.resolve(__dirname, "../../test/fixtures/navigation");

export const loadParser = async (): Promise<RustParser> => {
  await Parser.init();
  const parser = new Parser();
  // Bytes, not a path: web-tree-sitter loads a path with a dynamic import that Jest's CommonJS sandbox rejects.
  parser.setLanguage(await Language.load(fs.readFileSync(rustParserWasmPath())));
  return parser;
};

export const captureFixture = (capture: (filePath: string) => boolean = () => true): Snapshot =>
  captureDirectory(fixtureDirectory, "navigation", { capture });

export const openFixture = async (snapshot: Snapshot = captureFixture()): Promise<Engine> =>
  openEngine(snapshot, { providers: [typescript({ tsconfig: "tsconfig.json" }), rust({ parser: await loadParser() })] });

/** `file:line-endLine`, the shape the matrix rows are written in. */
export const spans = (entities: readonly Entity[]): string[] =>
  entities.map(({ location }) => `${location.file}:${location.line}-${location.endLine}`);
