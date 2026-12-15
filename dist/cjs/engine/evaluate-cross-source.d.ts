import type { Entity, Limit } from "./schema";
import type { Store } from "./store";
import type { JoinArg, OrderByArg } from "./steps";
export declare const joinByKey: (store: Store, input: readonly Entity[], arg: JoinArg) => {
    entities: Entity[];
    limits: Limit[];
};
export declare const orderBy: (input: readonly Entity[], arg: OrderByArg) => {
    entities: Entity[];
    limits: Limit[];
};
