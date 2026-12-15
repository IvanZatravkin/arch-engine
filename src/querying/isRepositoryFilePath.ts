/** Purpose: Share the repository-file query's dependency and Git-directory exclusions. */
export const isRepositoryFilePath = (filePath: string): boolean =>
  !filePath.split("/").some((part) => part === ".git" || part === "node_modules");
