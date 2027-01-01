import * as ast from "typescript7/ast";
import type { SnapshotFileSystem } from "../snapshot";
import { type QuerySession } from "./ts7-session";
export { declaredPackageNames } from "./module-specifiers";
export declare const canonicalPath: (files: SnapshotFileSystem, value: string) => string;
interface ConsumerResolutionInput {
    readonly session: QuerySession;
    readonly consumer: string;
    readonly specifier: ast.StringLiteralLikeNode | undefined;
    readonly files: SnapshotFileSystem;
}
/** Resolve the actual usage. Only an unbound bare external has no path. */
export declare const resolveConsumerTarget: ({ session, files, consumer, specifier, }: ConsumerResolutionInput) => string | undefined;
