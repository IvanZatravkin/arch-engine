import { type FactKey, type FactQuery } from "../index";
import type { PackageSurfaceFacts, PackageSurfaceQueryConfig } from "./types";
export type { PackageAliasFact, PackageDeclarationFact, PackageEntryFact, PackageEntryState, PackageLocation, PackageSurfaceFacts, PackageSurfaceQueryConfig } from "./types";
export declare const packageSurfaceFactsKey: FactKey<PackageSurfaceFacts>;
export declare const createPackageSurfaceQuery: (config: PackageSurfaceQueryConfig) => FactQuery<PackageSurfaceFacts>;
export declare const packageSurfaceExtension: (config: PackageSurfaceQueryConfig) => import("../../engine/extensions").EngineExtension;
export type { PackageSurfaceQueryConfig as PackageSurfaceConfig } from "./types";
