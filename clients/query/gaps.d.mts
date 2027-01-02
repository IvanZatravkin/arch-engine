import type { Answer, Limit } from './run.mjs';

export type TagCheckName = 'unknownValues' | 'missingTopic' | 'untaggedFeature' | 'duplicateHint';

export type GapClass = {
    cause: string;
    affects: readonly TagCheckName[];
    file?: string;
    line?: number;
    /** Left out by arch-engine's own selection rules. */
    policy?: boolean;
};

export type GapSummary = {
    cause: string;
    kind: string;
    count: number;
    files: string[];
    example: string;
};

export declare const TAG_CHECKS: readonly TagCheckName[];
export declare function classifyGap(limit: Limit): GapClass;
export declare function summarizeGaps(limits?: readonly Limit[], unmeasured?: Answer['unmeasured']): GapSummary[];
