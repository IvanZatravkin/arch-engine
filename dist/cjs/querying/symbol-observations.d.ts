import type { Node, SourceFile } from "typescript7/ast";
import { type QuerySession } from "./ts7-session";
export declare function installedPath(session: QuerySession, source: SourceFile): string | undefined;
export declare function externalPaths(session: QuerySession): (node: Node, file: string) => string | null | undefined;
