import type { OwnerVerification } from "./owners";
export declare const OWNERS_START = "<!-- archlens:owners:start -->";
export declare const OWNERS_END = "<!-- archlens:owners:end -->";
export declare const renderOwnersSection: (folder: string, verifications: readonly OwnerVerification[]) => string;
export declare const syncArchLensDocument: (existing: string | undefined, section: string, folder: string) => string;
export declare const removeOwnersSection: (existing: string, label?: string) => string;
