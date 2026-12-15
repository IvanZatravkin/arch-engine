/** Purpose: Export opt-in architecture rules over engine-collected facts. */
export { DEFAULT_MAX_FILE_LINES, fileLinesFindings } from "./file-lines";
export type { FileLinesGuidance, FileLinesPolicy } from "./file-lines";
export { hierarchyFindings, topLevelModule } from "./hierarchy";
export type { BranchDerivation, HierarchyPolicy } from "./hierarchy";
export { runRustArchitecture } from "./rust";
export type { RustArchitectureOptions } from "./rust";
