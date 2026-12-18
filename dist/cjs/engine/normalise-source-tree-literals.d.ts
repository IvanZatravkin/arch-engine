/** Purpose: Turn TypeScript call-literal facts into site entities and containment relations. */
import { type Entity, type Relation } from "./schema";
import type { CallLiteralFact, SymbolDeclarationRef } from "../querying/source-tree-facts";
export declare const normaliseSourceTreeLiterals: (facts: readonly CallLiteralFact[], ownerOf: (owner: SymbolDeclarationRef, filePath: string) => Entity | undefined, entities: Entity[], relations: Relation[]) => void;
