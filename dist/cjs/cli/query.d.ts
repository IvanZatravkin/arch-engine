/** Exit 0: an answer. 1: the query ran and its answer was none, several, not collected or not as expected. 2: bad steps or bad input. */
export declare const runQuery: (argv: readonly string[]) => Promise<number>;
