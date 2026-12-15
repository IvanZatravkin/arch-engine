import type { Project } from "ts-morph";
import { type QueryContext } from "../querying";
type FixtureOptions = {
    readonly layers?: readonly {
        name: string;
        root: string;
    }[];
    readonly sourceRoots?: readonly string[];
};
export declare const withArchitectureFixture: <T>(files: Readonly<Record<string, string>>, inspect: (context: QueryContext & {
    readonly project: Project;
}) => T, options?: FixtureOptions) => T;
export {};
