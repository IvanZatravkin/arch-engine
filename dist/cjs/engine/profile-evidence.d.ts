/** Attribute inert V8 samples to the existing normalized TypeScript callable entities. */
import type { CpuProfileCapture } from "../snapshot/cpu-profile";
import type { ProviderOutput } from "./store";
export declare const profileEvidence: (capture: CpuProfileCapture, typescript: readonly ProviderOutput[], capturedFiles: Readonly<Record<string, string>>) => ProviderOutput;
