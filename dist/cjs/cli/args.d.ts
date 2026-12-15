/** Purpose: Parse the flags the commands share: valued options, switches and positional arguments, rejecting anything else. */
export declare class UsageError extends Error {
}
export interface Flags {
    readonly values: ReadonlyMap<string, string>;
    readonly switches: ReadonlySet<string>;
    readonly positional: readonly string[];
}
export declare const parseFlags: (argv: readonly string[], valued: readonly string[], switches: readonly string[]) => Flags;
export declare const nonNegative: (flags: Flags, name: string, fallback: number) => number;
