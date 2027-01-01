import * as ast from "typescript7/ast";
import { type ModuleResolutionEntry, type RawCompilerOptions, type ResolutionMode } from "typescript7/sync";
import type { Ts7Host } from "./ts7-host";
import type { Lookup } from "./ts7-resolution-workspace";
import type { ModuleTarget } from "./typescript-evidence";
export interface Request {
    readonly directory: string;
    readonly name: string;
    readonly mode: ResolutionMode;
}
export declare const plainName: (name: string) => string;
/**
 * Look for candidate spellings, including in template expressions, JSX and JSDoc.
 * Starting a scanner at each marker avoids needing parser state for the enclosing text.
 * A false positive cannot create an edge. Only final program usage nodes can do that.
 */
export declare const candidateImports: (bytes: ReadonlyMap<string, string>) => Map<string, Set<string>>;
/**
 * A baseUrl is a last-choice path pattern. TS7 applies module mode, package imports
 * and suffix rules to its substitution. An existing pattern never retries baseUrl.
 */
export declare const lookupOptions: (options: RawCompilerOptions, baseUrl: string | undefined, candidates: ReadonlyMap<string, ReadonlySet<string>>) => RawCompilerOptions;
export declare const staticEntries: (candidates: ReadonlyMap<string, ReadonlySet<string>>, prime: (requests: Request[]) => void, lookup: (name: string, directory: string, mode: ResolutionMode) => Lookup & {
    override: boolean;
}) => ModuleResolutionEntry[];
/** Excluded JS has no program metadata. Only captured manifests may supply its format. */
export declare function impliedFormat(host: Ts7Host, source: ast.SourceFile): ResolutionMode;
export declare function resolutionFor(host: Ts7Host, literal: ast.StringLiteralLikeNode): ModuleTarget;
