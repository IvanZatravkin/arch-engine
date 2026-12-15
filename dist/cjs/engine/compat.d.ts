/** Purpose: Let a rule that already holds a CodebaseModel ask the same queries, over the facts its config collected. */
import type { CodebaseModel } from "../querying";
import { type Engine } from "./open";
/**
 * Queries over the facts a model already holds. A family its config did not collect, such as symbol relations, answers
 * `not-collected`, and there is no file listing, so `repositoryFiles` does too.
 */
export declare const queryModel: (model: CodebaseModel) => Engine;
export * from "../core";
export * from "../querying";
export * from "../reporting";
export * from "../rust";
