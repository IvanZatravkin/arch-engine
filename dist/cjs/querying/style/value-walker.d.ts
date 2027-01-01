/** Purpose: Resolve authored CSS values, selectors, helpers, and unresolved producers. */
import * as ast from "typescript7/ast";
import type { StyleBindings } from "./bindings";
import { type StyleInputBindings } from "./input-provenance";
import { type StylePropertyOrigin, type StyleSelectorPredicate } from "./property-metadata";
import type { StyleValueFacts } from "./values";
export interface StylePath {
    readonly lookup: StyleBindings;
    readonly facts: StyleValueFacts;
    readonly seen: Set<ast.Node>;
    readonly bindings: StyleInputBindings;
    readonly rootFunction: boolean;
    readonly producers: readonly string[];
    readonly producerTargets: readonly StylePropertyOrigin[];
    readonly producerOccurrences: readonly StylePropertyOrigin[];
    readonly selectors: readonly string[];
}
export type VisitStyle = (node: ast.Node, path: StylePath) => void;
export declare function collectStyleValues(styles: readonly ast.Node[], lookup: StyleBindings, isSelector: StyleSelectorPredicate | undefined): StyleValueFacts;
