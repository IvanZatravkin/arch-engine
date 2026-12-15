import { type Entity, type Limit, type StepCount, type Touched } from "./schema";
import { type Step } from "./steps";
import type { Store } from "./store";
export interface Evaluation {
    readonly items: readonly Entity[];
    readonly limits: readonly Limit[];
    readonly steps: readonly Step[];
    readonly touched: Touched;
    readonly trace: readonly StepCount[];
    readonly selection?: readonly Entity[];
}
export declare const evaluate: (store: Store, steps: readonly Step[]) => Evaluation;
