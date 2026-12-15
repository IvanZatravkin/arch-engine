import { type SourceFile } from "ts-morph";
import { type ModuleObservationCollection } from "./module-observations";
import { type QueryContext, type SourceModuleFact } from "./index";
import type { ModuleObservation, TypeScriptEvidence } from "./typescript-evidence";
/** Collect both legacy module facts and review evidence in one declaration/module pass. */
export declare const collectReviewTree: (context: QueryContext, modules: readonly SourceModuleFact[], sourceFiles: ReadonlyMap<string, SourceFile>) => ModuleObservationCollection & {
    readonly typescriptEvidence: TypeScriptEvidence;
};
/** Assemble TypeScript review evidence from collected modules and optional pre-collected module sites. */
export declare const assembleReviewEvidence: (context: QueryContext, modules: readonly SourceModuleFact[], sourceFiles: ReadonlyMap<string, SourceFile>, moduleSites?: readonly ModuleObservation[], shadowedRequires?: ReadonlySet<string>) => TypeScriptEvidence;
