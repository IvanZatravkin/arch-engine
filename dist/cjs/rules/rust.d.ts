import type { Parser as RustParser } from "web-tree-sitter";
interface RustArchitectureOptions {
    /** Absolute or caller-relative path to the crate root. */
    readonly rootDirectory: string;
    /** An initialized parser; callers that supply it retain ownership. */
    readonly parser?: RustParser;
    /** Runtime `use` dependencies by Rust top-level module. */
    readonly layers: Readonly<Record<string, readonly string[]>>;
    readonly sql?: {
        readonly homePattern: string;
        readonly ruleId: "sql-outside-store" | "sql-outside-repository";
        readonly guidance: {
            readonly why: string;
            readonly how: string;
        };
    };
    readonly rolePrefixes?: readonly {
        readonly prefix: string;
        readonly role: string;
    }[];
    readonly layerGuidance: {
        readonly why: string;
        readonly how: string;
    };
    readonly maxLines?: number;
}
/**
 * Run common Rust checks and print findings using the standard formatter. The parser runtime remains optional until called.
 * Returns 0 when clean and 1 when policy findings are printed; analysis failures throw.
 */
export declare const runRustArchitecture: (options: RustArchitectureOptions) => Promise<number>;
export type { RustArchitectureOptions };
