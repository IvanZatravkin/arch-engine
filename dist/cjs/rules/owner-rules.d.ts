/** Purpose: Build fact-backed advisory scoped-bypass and test-only-export findings, and emit ESLint flat-config snippets from `arch-owners.json`. */
import { type ArchitectureFinding } from "../core";
import { type OwnerFacts, type OwnerVerification, type OwnersManifest } from "./owners";
export interface ScopedBypassOptions {
    readonly changedFiles?: readonly string[];
    readonly verifications?: readonly OwnerVerification[];
}
export declare const scopedBypassFindings: (manifest: OwnersManifest, facts: OwnerFacts, options?: ScopedBypassOptions) => ArchitectureFinding[];
export interface TestOnlyExportOptions {
    readonly changedFiles?: readonly string[];
    readonly isEntry?: (filePath: string) => boolean;
    readonly isExcludedProd?: (filePath: string) => boolean;
}
export declare const testOnlyExportFindings: (facts: OwnerFacts, options?: TestOnlyExportOptions) => ArchitectureFinding[];
export interface EslintFlatConfigBlock {
    readonly files: readonly string[];
    readonly ignores: readonly string[];
    readonly rules: Readonly<Record<string, readonly unknown[]>>;
}
/** Emit ESLint flat-config overrides (`no-restricted-syntax` / `no-restricted-imports`), merging overlapping scopes so rules do not clobber each other. */
export declare const eslintOwnersConfig: (manifest: OwnersManifest) => EslintFlatConfigBlock[];
export declare const emitEslintOwnersConfig: (manifest: OwnersManifest) => string;
