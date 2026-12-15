/** Purpose: Expose consumer-configured, verdict-free style syntax facts. */
import { styleCapabilitySignature, stylePropertySignature, type StyleDefinitionFact, type StyleQueryConfig } from "./style/values";
import { type FactQuery } from "./index";
declare const createStyleQuery: (config: StyleQueryConfig) => FactQuery<StyleDefinitionFact>;
export { createStyleQuery, styleCapabilitySignature, stylePropertySignature };
export type { StyleAttributeSelector, StyleDefinitionFact, StylePropertyFact, StyleQueryConfig, StylePropertyOrigin, StyleScalar, StyleSelectorPredicate, } from "./style/values";
/** Adds the selected style facts to the shared entity store without assigning consumer policy. */
export declare const styleProvenanceExtension: (config: StyleQueryConfig) => import("../engine/extensions").EngineExtension;
