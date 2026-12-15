/** Purpose: Traverse function, conditional, and transparent style expression branches. */
import { Node as MorphNode } from "ts-morph";
import { type StyleInputBindings } from "./input-provenance";
import type { StyleValueFacts } from "./values";
import type { StylePropertyOrigin } from "./property-metadata";
type VisitStyle = (node: MorphNode, facts: StyleValueFacts, seen: Set<MorphNode>, rootDirectory: string, bindings: StyleInputBindings, rootFunction: boolean, producers?: readonly string[], producerTargets?: readonly StylePropertyOrigin[], producerOccurrences?: readonly StylePropertyOrigin[], selectors?: readonly string[]) => void;
export declare const visitStyleBranch: (node: MorphNode, facts: StyleValueFacts, seen: Set<MorphNode>, rootDirectory: string, bindings: StyleInputBindings, rootFunction: boolean, producers: readonly string[], producerTargets: readonly StylePropertyOrigin[], producerOccurrences: readonly StylePropertyOrigin[], selectors: readonly string[], visit: VisitStyle) => boolean;
export {};
