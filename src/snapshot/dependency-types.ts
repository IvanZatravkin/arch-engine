/** Purpose: Offer installed package types to the compiler without capturing them: a read-only view of `node_modules`. */
import fs from "node:fs";
import path from "node:path";

import type { DependencyView } from "./filesystem";

/** Serves only paths with a `node_modules` segment; the realpath may leave it, as pnpm's store does. */
export const installedDependencyTypes = (): DependencyView => ({
  directoryExists: (absolutePath) => fs.statSync(absolutePath, { throwIfNoEntry: false })?.isDirectory() ?? false,
  fileExists: (absolutePath) => fs.statSync(absolutePath, { throwIfNoEntry: false })?.isFile() ?? false,
  readDirectory: (absolutePath) => fs.readdirSync(absolutePath, { withFileTypes: true }).map((entry) => ({
    isDirectory: entry.isDirectory() || (entry.isSymbolicLink() && fs.statSync(path.join(absolutePath, entry.name), { throwIfNoEntry: false })?.isDirectory() === true),
    name: entry.name,
  })),
  readFile: (absolutePath) => fs.statSync(absolutePath, { throwIfNoEntry: false })?.isFile() ? fs.readFileSync(absolutePath, "utf8").replace(/^﻿/u, "") : undefined,
  realpath: (absolutePath) => fs.existsSync(absolutePath) ? fs.realpathSync(absolutePath) : absolutePath,
});
