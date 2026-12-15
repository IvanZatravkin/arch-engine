/** Purpose: Define the generic diagnostic shape and rule contract. */

import type { CodebaseModel } from "../querying";

export interface FindingSource {
  readonly filePath: string;
  readonly line?: number;
  readonly column?: number;
}

export interface ArchitectureFinding {
  readonly ruleId: string;
  readonly source: FindingSource;
  readonly what: string;
  readonly why: string;
  readonly how: string;
}

export type ArchitectureRule = (model: CodebaseModel) => readonly ArchitectureFinding[];

export const finding = (
  ruleId: string,
  filePath: string,
  what: string,
  why: string,
  how: string,
  line?: number,
  column?: number,
): ArchitectureFinding => ({
  how,
  ruleId,
  source: { column, filePath, line },
  what,
  why,
});

export { collectArchitectureFacts, runArchitecture } from "./runner";
export type { ArchitectureConfig } from "./runner";
export { isSourceFile } from "./source-globs";
