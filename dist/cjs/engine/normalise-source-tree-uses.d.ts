/** Purpose: Normalise Rust use-site facts into site:use entities and imports/re-exports relations. */
import type { SourceDeclarationFact, RustUseSiteFact } from "../querying/source-tree-facts";
import { type Entity, type Relation } from "./schema";
/** Emit `site:use` entities, enclosing `contains` edges, and cross-file `imports`/`re-exports` relations. */
export declare const normaliseRustUses: (rustUses: readonly RustUseSiteFact[], modules: ReadonlyMap<string, Entity>, entityFor: ReadonlyMap<SourceDeclarationFact, Entity>, resolvedCertainty: "compiler" | "syntax", entities: Entity[], relations: Relation[]) => void;
