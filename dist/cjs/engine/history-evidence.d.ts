/** Purpose: Reduce captured Git records into uniquely keyed, measured HEAD file evidence. */
import { type GitHistoryCapture } from "../snapshot/git-history";
import type { ProviderOutput } from "./store";
/** `headPaths` is the complete HEAD inventory, including known paths whose text was not captured. */
export declare const historyEvidence: (history: GitHistoryCapture, headPaths: readonly string[]) => ProviderOutput;
