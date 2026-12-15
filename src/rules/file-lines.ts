/** Purpose: Enforce consumer-selected physical line-count limits over repository file facts. */
import path from "node:path";

import { finding, type ArchitectureRule } from "../core";
import { diagnosticError } from "../querying";

import type { FactKey, RepositoryFileFact } from "../querying";

export const DEFAULT_MAX_FILE_LINES = 250;

interface FileLinesGuidance {
  readonly how?: string | ((filePath: string) => string);
  readonly why?: string;
}

interface FileLinesPolicy {
  readonly exclude?: readonly string[];
  readonly guidance?: FileLinesGuidance;
  readonly include?: readonly string[];
  readonly maxLines?: number;
  readonly ruleId?: string;
}

const defaultWhy = "Small files keep one responsibility in view, make reviews and navigation faster, and stop unrelated " +
  "concerns from accumulating in one place, matching the 250-line TypeScript file-size limit.";
const defaultHow = "Split the file by responsibility into smaller modules or test files.";

const validatePolicy = (policy: FileLinesPolicy): number => {
  const maxLines = policy.maxLines ?? DEFAULT_MAX_FILE_LINES;
  if (!Number.isInteger(maxLines) || maxLines < 1) throw diagnosticError(
    `File-lines policy must declare a positive integer maxLines: got ${String(maxLines)}.`,
    "A limit below 1 or non-integer cannot enforce a meaningful file-size ceiling.",
    "Set maxLines to a positive integer (default 250) or omit it.",
  );
  return maxLines;
};

const matchesAny = (filePath: string, globs: readonly string[]): boolean =>
  globs.some((pattern) => path.posix.matchesGlob(filePath, pattern));

const shouldCheck = (filePath: string, policy: FileLinesPolicy): boolean =>
  (policy.include === undefined || matchesAny(filePath, policy.include)) &&
  (policy.exclude === undefined || !matchesAny(filePath, policy.exclude));

export const fileLinesFindings = (
  policy: FileLinesPolicy,
  factKey: FactKey<RepositoryFileFact>,
): ArchitectureRule => (model) => {
  const maxLines = validatePolicy(policy);
  const ruleId = policy.ruleId ?? "file-size";
  const why = policy.guidance?.why ?? defaultWhy;
  const how = (filePath: string): string => {
    const guidance = policy.guidance?.how;
    return typeof guidance === "function" ? guidance(filePath) : guidance ?? defaultHow;
  };

  return model.facts.read(factKey)
    .filter(({ filePath, lineCount }) => shouldCheck(filePath, policy) && lineCount > maxLines)
    .map(({ filePath, lineCount }) => finding(
      ruleId,
      filePath,
      `${filePath} has ${String(lineCount)} lines, above the ${String(maxLines)}-line limit (counting blank and comment lines).`,
      why,
      how(filePath),
    ));
};

export type { FileLinesGuidance, FileLinesPolicy };
