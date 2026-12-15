import type { DependencyView } from "./filesystem";
/** Serves only paths with a `node_modules` segment; the realpath may leave it, as pnpm's store does. */
export declare const installedDependencyTypes: () => DependencyView;
