/** Purpose: Collect depth-one string literals from TypeScript call arguments. */
import { Node, type SourceFile } from "ts-morph";
import type { CallLiteralFact, SymbolDeclarationRef } from "./source-tree-facts";
export declare const collectCallLiterals: (sourceFiles: Iterable<SourceFile>, rootDirectory: string, owners: ReadonlyMap<Node, SymbolDeclarationRef>, ends?: boolean) => CallLiteralFact[];
