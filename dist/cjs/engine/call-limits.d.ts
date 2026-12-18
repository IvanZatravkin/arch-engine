import type { Entity, Limit } from "./schema";
import { type Step } from "./steps";
import type { Store } from "./store";
export declare const refusedCallLimits: (store: Store, step: Step, index: number, eligible: readonly string[], input: readonly Entity[] | undefined, output: readonly Entity[]) => Limit[];
