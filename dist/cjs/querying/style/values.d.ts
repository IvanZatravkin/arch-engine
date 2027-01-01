import type { QuerySession } from "../ts7-session";
import type { PackageExportSelector, SymbolIdentity } from "../ts7-symbols";
import { type StylePropertyOrigin, type StyleScalar, type StyleSelectorPredicate } from "./property-metadata";
interface StyleAttributeSelector {
    readonly name: string;
    readonly helper?: PackageExportSelector;
    readonly helperMode?: "only" | "unwrap";
}
interface StyleQueryConfig {
    readonly factories: readonly PackageExportSelector[];
    readonly id: string;
    readonly isSelector?: StyleSelectorPredicate;
    readonly jsxAttributes?: readonly StyleAttributeSelector[];
}
interface StylePropertyFact {
    readonly declarationScope: string;
    readonly inputs: readonly string[];
    readonly line: number;
    readonly literals: readonly string[];
    readonly literalValue: StyleScalar | undefined;
    readonly name: string;
    readonly origin: StylePropertyOrigin;
    readonly producers: readonly string[];
    readonly producerTargets: readonly StylePropertyOrigin[];
    readonly producerOccurrences: readonly StylePropertyOrigin[];
    readonly selectors: readonly string[];
    readonly value: string;
    readonly valueSignature: string;
}
declare const stylePropertySignature: ({ name, selectors, valueSignature, }: StylePropertyFact) => string;
declare const styleCapabilitySignature: (properties: readonly StylePropertyFact[]) => readonly string[];
interface StyleValueFacts {
    calls: Set<string>;
    readonly isSelector: StyleSelectorPredicate | undefined;
    properties: StylePropertyFact[];
    unresolved: Set<string>;
    unknownValues: StylePropertyOrigin[];
}
interface StyleDefinitionFact {
    readonly calls: readonly string[];
    readonly column: number;
    readonly endColumn: number;
    readonly endLine: number;
    readonly filePath: string;
    readonly id: string;
    readonly intrinsic: string | undefined;
    readonly line: number;
    readonly properties: readonly StylePropertyFact[];
    readonly symbol: string;
    readonly target: readonly SymbolIdentity[];
    readonly unresolved: readonly string[];
    readonly unknownValues: readonly StylePropertyOrigin[];
}
declare const collectStyleDefinitions: (session: QuerySession, productionFiles: ReadonlySet<string>, root: string, config: StyleQueryConfig) => StyleDefinitionFact[];
export { collectStyleDefinitions, styleCapabilitySignature, stylePropertySignature, };
export type { StyleAttributeSelector, StyleDefinitionFact, StylePropertyFact, StyleQueryConfig, StyleValueFacts, };
export type { StylePropertyOrigin, StyleScalar, StyleSelectorPredicate } from "./property-metadata";
