/** Exit 0: the census ran and the gate passes. 1: the gate fails. 2: bad flags or input. */
export declare const runDiagnose: (argv: readonly string[]) => Promise<number>;
