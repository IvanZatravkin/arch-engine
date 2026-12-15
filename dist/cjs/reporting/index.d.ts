/** Purpose: Render completed generic findings without inspecting source or applying policy. */
import type { ArchitectureFinding } from "../core";
export declare const formatFinding: (finding: ArchitectureFinding) => string;
export declare const formatFindings: (findings: readonly ArchitectureFinding[]) => string;
