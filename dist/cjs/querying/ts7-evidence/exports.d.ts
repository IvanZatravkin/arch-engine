import type { Node, SourceFile } from "typescript7/ast";
import type { QuerySession } from "../ts7-session";
import type { TypeScriptEvidence } from "../typescript-evidence";
import type { Fingerprint } from "./content";
import { type Index } from "./declarations";
import type { Answers } from "./semantics";
import { renderSignatures } from "./signatures";
interface ExportSite {
    readonly node: Node;
    readonly typeOnly: boolean;
}
export interface Entry extends ExportSite {
    readonly name: string;
    readonly declaration?: Node;
    readonly moduleNamespace?: boolean;
    readonly incomplete?: boolean;
}
export declare function exportsOf(session: QuerySession, source: SourceFile, answers: Answers): Entry[];
export declare function collectDeclarations(session: QuerySession, index: Index, answers: Answers, components: ReadonlySet<Node>, fingerprint: Fingerprint, render?: typeof renderSignatures): Pick<TypeScriptEvidence, "declarations" | "modules">;
export {};
