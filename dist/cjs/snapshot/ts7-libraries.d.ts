interface Ts7Libraries {
    readonly executable: string;
    readonly libraries: ReadonlyMap<string, string>;
    readonly defaultLibPath: string;
    readonly identity: string | undefined;
}
/** Only the engine's pinned compiler distribution can supply default library bytes. */
export declare const loadTs7Libraries: () => Ts7Libraries;
export {};
