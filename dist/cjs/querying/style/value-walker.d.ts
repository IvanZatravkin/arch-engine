/** Purpose: Resolve authored CSS values, selectors, helpers, and unresolved producers. */
import { Node as MorphNode } from "ts-morph";
import { type StyleSelectorPredicate } from "./property-metadata";
import type { StyleValueFacts } from "./values";
declare const collectStyleValues: (styles: readonly MorphNode[], rootDirectory: string, isSelector: StyleSelectorPredicate | undefined) => StyleValueFacts;
export { collectStyleValues };
