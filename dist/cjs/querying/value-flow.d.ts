import { type FactQuery } from "./index";
import { type PackageExportSelector, type SymbolIdentity } from "./ts7-symbols";
interface CallResultSelector {
    readonly members: readonly string[];
    readonly origin: PackageExportSelector;
}
interface ValueFlowQueryConfig {
    readonly calls: readonly CallResultSelector[];
    readonly id: string;
    readonly styleAttributes?: readonly string[];
}
interface ValueConsumptionFact {
    readonly filePath: string;
    readonly kind: "jsx-attribute" | "object-property" | "style-property";
    readonly line: number;
    readonly name: string;
    readonly target: readonly SymbolIdentity[];
}
interface CallResultFlowFact {
    readonly call: {
        readonly filePath: string;
        readonly line: number;
    };
    readonly consumptions: readonly ValueConsumptionFact[];
    readonly member: string;
    readonly origin: PackageExportSelector;
}
declare const createValueFlowQuery: (config: ValueFlowQueryConfig) => FactQuery<CallResultFlowFact>;
export { createValueFlowQuery };
export type { CallResultFlowFact, CallResultSelector, ValueConsumptionFact, ValueFlowQueryConfig };
