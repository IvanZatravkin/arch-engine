import type { EngineExtensionOutput } from "../../engine/extensions";
import type { ProviderOutput } from "../../engine/store";
import type { PackageSurfaceFacts } from "./types";
declare const normalise: (fact: PackageSurfaceFacts | undefined, base: ProviderOutput) => EngineExtensionOutput;
export { normalise as normalisePackageSurface };
