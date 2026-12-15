import type { CodebaseModel } from "../querying";
import type { Engine } from "../engine";
import type { Snapshot } from "../snapshot";
import { type BaselineEntry } from "./baseline";
import type { Census } from "./census";
import { type GateRule } from "./rule";
/** The gate's composition: what runs, what can fail it and what debt it accepts. The runner owns it, so it can say what the gate leaves out. */
export interface GateConfig {
    /** Every rule the gate runs. */
    readonly rules: readonly GateRule[];
    /** Selector keys whose new findings fail the gate; absent selector keys default to the finding id. */
    readonly gating: readonly string[];
    /** Every rule the project defines. One that is not in `rules` is shown as `unregistered`. */
    readonly defined?: readonly GateRule[];
    readonly baseline?: {
        readonly file: string;
        readonly entries: readonly BaselineEntry[];
    };
    /** Additional census conditions that fail the gate when enabled. */
    readonly failOn?: {
        readonly stale?: boolean;
        readonly fullyBaselined?: boolean;
        readonly incomplete?: boolean;
        /** Also fail complete, empty declared targets on report-only rules. */
        readonly emptyTarget?: boolean;
        readonly outsideScope?: boolean;
    };
    /** Builds the facts `LegacyRule`s read; used by the command, which holds only a snapshot. */
    readonly model?: (snapshot: Snapshot) => CodebaseModel;
}
export declare const runGate: (engine: Engine, config: GateConfig, model?: () => CodebaseModel) => Census;
