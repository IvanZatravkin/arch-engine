/** Purpose: Resolve style helper calls and finite recipe-map branches. */
import { Node as MorphNode, type CallExpression } from "ts-morph";
import { type StyleInputBindings } from "./input-provenance";
import { type StylePropertyOrigin } from "./property-metadata";
import type { StyleValueFacts } from "./values";
type VisitStyle = (node: MorphNode, facts: StyleValueFacts, seen: Set<MorphNode>, rootDirectory: string, bindings: StyleInputBindings, rootFunction: boolean, producers?: readonly string[], producerTargets?: readonly StylePropertyOrigin[], producerOccurrences?: readonly StylePropertyOrigin[], selectors?: readonly string[]) => void;
declare const visitStyleCall: (node: CallExpression, facts: StyleValueFacts, seen: Set<MorphNode>, rootDirectory: string, bindings: StyleInputBindings, producers: readonly string[], producerTargets: readonly StylePropertyOrigin[], producerOccurrences: readonly StylePropertyOrigin[], selectors: readonly string[], visit: VisitStyle) => void;
export { visitStyleCall };
