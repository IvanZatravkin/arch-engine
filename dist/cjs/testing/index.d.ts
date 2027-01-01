import type { RawCompilerOptions } from "typescript7/sync";
import type { QueryContext } from "../querying";
type FixtureOptions = {
    readonly compilerOptions?: RawCompilerOptions;
    readonly supportPaths?: readonly string[];
    readonly layers?: readonly {
        name: string;
        root: string;
    }[];
    readonly sourceRoots?: readonly string[];
};
export declare const withArchitectureFixture: <T>(files: Readonly<Record<string, string>>, inspect: (context: QueryContext) => T, options?: FixtureOptions) => T;
export {};
