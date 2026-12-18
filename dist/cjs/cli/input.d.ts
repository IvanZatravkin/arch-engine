import { type Engine, type EngineProvider, type Step } from "../engine";
import { type Snapshot } from "../snapshot";
import { type Flags } from "./args";
export declare const INPUT_FLAGS: readonly ["--rev", "--repo", "--dir", "--tsconfig", "--cache-dir"];
export declare const EVIDENCE_FLAGS: readonly ["--history-base", "--profile", "--source-root", "--runtime-manifest"];
/** The providers the snapshot has sources for; one that cannot start stays in the list as `unavailable`, so queries over its files say not-collected. */
export declare const providersFor: (snapshot: Snapshot, tsconfig: string, steps?: readonly Step[]) => Promise<EngineProvider[]>;
export declare const openInput: (flags: Flags, steps?: readonly Step[]) => Promise<{
    readonly snapshot: Snapshot;
    readonly engine: Engine;
}>;
