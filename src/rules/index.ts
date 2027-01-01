/** Purpose: Export opt-in architecture rules over engine-collected facts. */
export { DEFAULT_MAX_FILE_LINES, fileLinesFindings } from "./file-lines";
export type { FileLinesGuidance, FileLinesPolicy } from "./file-lines";
export { hierarchyFindings, topLevelModule } from "./hierarchy";
export type { BranchDerivation, HierarchyPolicy } from "./hierarchy";
export {
  declKey, governedFolders, managedArchLensFolders, parseOwnersManifest, resolveReplacedTargets, verifyOwners,
} from "./owners";
export { OWNERS_END, OWNERS_START, removeOwnersSection, renderOwnersSection, syncArchLensDocument } from "./owners-doc";
export type {
  OwnerAllowEntry, OwnerDeclaration, OwnerFacts, OwnerIssue, OwnerIssueKind, OwnerLocation, OwnerRef,
  OwnerVerification, OwnersManifest, ReplacedTargetResolution,
} from "./owners";
export {
  emitEslintOwnersConfig, eslintOwnersConfig, scopedBypassFindings, testOnlyExportFindings,
} from "./owner-rules";
export type { EslintFlatConfigBlock, ScopedBypassOptions, TestOnlyExportOptions } from "./owner-rules";
export { runRustArchitecture } from "./rust";
export type { RustArchitectureOptions } from "./rust";
