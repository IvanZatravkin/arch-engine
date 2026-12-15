/** Purpose: Share what every capture adapter decides: which files get their text read, and within which budget. */
import type { UncapturedEntry } from "./snapshot";
export interface CaptureOptions {
    /**
     * Extra files worth capturing beyond `required`. Defaults to TypeScript, JavaScript and JSON, which resolution may read anywhere.
     * Composes with `defaultExcluded`, so binary assets never consume the text budget even when a custom predicate is passed.
     */
    readonly capture?: (filePath: string) => boolean;
    readonly maxFileBytes?: number;
    readonly maxTotalBytes?: number;
    /** Files a query asked for, such as files to measure: budgeted last, so they can never starve sources, manifests or resolution. */
    readonly queried?: (filePath: string) => boolean;
    /** Files the run cannot do without, such as the config's sources: budgeted first, with the project manifests. */
    readonly required?: (filePath: string) => boolean;
    /** Throw on the first limit instead of recording it. */
    readonly strict?: boolean;
}
export type CaptureTier = 0 | 1 | 2 | 3;
export declare const defaultCapture: (filePath: string) => boolean;
/** Binary assets are excluded from text capture regardless of a consumer `capture` filter, so they never consume the text budget. */
export declare const defaultExcluded: (filePath: string) => boolean;
/** The `.git` and `node_modules` directories are never captured; the latter is the dependency view's business. */
export declare const excludedDirectory: (filePath: string) => string | undefined;
/** Evaluate default binary exclusions and the selection union once per candidate before manifest promotion so rejected paths never enter budget tiers. */
export declare const captureTier: (filePath: string, { capture, queried, required }?: Pick<CaptureOptions, "capture" | "queried" | "required">) => CaptureTier;
/** Decides, for every file the adapter found, whether its text is read; the rest become inventory entries. Tiers: required, default extras, queried. */
export declare const planCapture: (files: readonly {
    readonly path: string;
    readonly size: number;
    readonly tier?: CaptureTier;
}[], { capture, maxFileBytes, maxTotalBytes, queried, required, strict }: CaptureOptions) => {
    readonly read: ReadonlySet<string>;
    readonly skipped: readonly UncapturedEntry[];
};
