import type { GapSummary, TagCheckName } from './gaps.mjs';
import type { Answer, Head, Limit, RuleStatus, State } from './run.mjs';
import type { TagQueryView, TagSuggestion } from './tags.mjs';

export type TagRulesSwitch = {
    unknownValues?: boolean;
    requireTags?: boolean;
    duplicateHint?: boolean;
};

export type TagRulesOptions = {
    repo: string;
    head: Head;
    /** A commit. */
    base?: string;
    project?: string;
    tagsFile?: string;
    mapDir?: string;
    binary?: string;
    build?: string;
    rules?: TagRulesSwitch;
    maxMatches?: number;
    showAll?: boolean;
    ignoreMapTypes?: string[];
    excludePaths?: (file: string) => boolean;
    /** Folders whose code needs no tags; unknown tags there are still errors. */
    excludeFolders?: string[];
};

export type TagRuleError =
    | {
          code: 'unknown-tag' | 'dangling-feature';
          file: string;
          line: number;
          tagLine: number;
          symbol?: string;
          dimension: string;
          value: string;
          suggestions: TagSuggestion[];
          message: string;
      }
    | {
          code: 'missing-topic';
          file: string;
          line: number;
          symbol: string;
          kind: string;
          message: string;
      }
    | {
          code: 'untagged-feature';
          featureId: string;
          status: string;
          title: string;
          message: string;
      };

export type DuplicateMatch = {
    file: string;
    line: number;
    symbol: string;
    language: string;
    sharedTopics: string[];
    usingFiles?: number;
    /** False when `usingFiles` is a lower bound. */
    usingFilesComplete?: false;
};

export type DuplicateHint = {
    file: string;
    line: number;
    symbol: string;
    topics: string[];
    matches: DuplicateMatch[];
    totalMatches: number;
    message: string;
};

export type TagRuleStats = {
    totalTags: number;
    /** New exports that are functions, so that they owe a topic. The three counts add up to all. */
    newExportedDeclarations: number;
    newExportedNonFunctions: number;
    /** Nobody can tell what these are; those without a topic are in `notChecked`. */
    newExportedUndecided: number;
    checkedFeatures: number;
    duplicateCandidates: number;
    taggedFiles: number;
    taggedDeclarations: number;
};

export type NotChecked = {
    cause: string;
    /** For a new export nobody can classify: whether it is written as a call. */
    code?: 'undecided-call' | 'undecided-export';
    file?: string;
    line?: number;
    symbol?: string;
};

export type TagCheck = {
    complete: boolean;
    checked: number;
    excluded: number;
    notChecked: NotChecked[];
};

export type TagRuleReport = {
    status: RuleStatus;
    snapshot: string;
    state: State;
    tags: TagQueryView;
    /** Null for a check that was not asked for. */
    checks: Record<TagCheckName, TagCheck | null>;
    /** One line per cause; `limits` keeps every row. */
    gaps: GapSummary[];
    /** Tracked files arch-engine never reads because of their folder; they are counted as excluded, not checked. */
    leftOutByFolder: string[];
    errors: TagRuleError[];
    hints: DuplicateHint[];
    limits: Limit[];
    unmeasured: Answer['unmeasured'];
    stats: TagRuleStats;
    note?: string;
};

export declare function checkTagRules(options: TagRulesOptions): Promise<TagRuleReport>;
