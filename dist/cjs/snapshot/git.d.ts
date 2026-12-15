import { type CaptureOptions } from "./capture";
import { type Snapshot } from "./snapshot";
export declare const runGitCapture: (repository: string, args: readonly string[], options?: {
    readonly input?: string;
    readonly maxBuffer?: number;
    readonly timeout?: number;
}) => Buffer;
export declare const captureGit: (repository: string, revision: string, options?: CaptureOptions) => Snapshot;
