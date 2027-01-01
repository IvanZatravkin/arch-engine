/** Exit 0: ok (or advisory-only). 1: verification issue, drift with --check, or unsafe guide path. 2: bad flags or input. */
export declare const runOwners: (argv: readonly string[]) => Promise<number>;
