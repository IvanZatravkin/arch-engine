import { type Engine } from "../engine";
import { type Snapshot } from "../snapshot";
import { type Flags } from "./args";
export declare const INPUT_FLAGS: readonly ["--rev", "--repo", "--dir", "--tsconfig", "--cache-dir"];
export declare const EVIDENCE_FLAGS: readonly ["--history-base", "--profile", "--source-root", "--runtime-manifest"];
export declare const openInput: (flags: Flags) => Promise<{
    readonly snapshot: Snapshot;
    readonly engine: Engine;
}>;
