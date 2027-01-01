import type { Node, SourceFile } from "typescript7/ast";
import { type APIRequestGenerator, type Symbol as CompilerSymbol } from "typescript7/sync";
import { type QuerySession } from "../ts7-session";
import type { Index } from "./declarations";
import { type Site } from "./sites";
export interface Answers {
    readonly isLibrary: QuerySession["isLibrary"];
    readonly symbols: ReadonlyMap<Node, CompilerSymbol | undefined>;
    readonly targets: ReadonlyMap<Site, CompilerSymbol | undefined>;
    readonly aliases: ReadonlyMap<CompilerSymbol, CompilerSymbol | undefined>;
    readonly roots: ReadonlyMap<CompilerSymbol, readonly CompilerSymbol[]>;
    readonly selected: ReadonlyMap<Node, Node | undefined>;
    readonly alternatives: ReadonlyMap<Site, readonly Node[]>;
    readonly incomplete: ReadonlySet<Site>;
    readonly exports: ReadonlyMap<SourceFile, readonly CompilerSymbol[]>;
    readonly declarations: (symbol?: CompilerSymbol) => readonly Node[];
    readonly value: (symbol?: CompilerSymbol) => Node | undefined;
}
export declare function batch<K, V>(session: QuerySession, inputs: readonly K[], operation: (item: K) => APIRequestGenerator<V>): V[];
export declare function paired<K, V>(keys: readonly K[], values: readonly V[]): Map<K, V>;
export declare function querySites(session: QuerySession, index: Index, sites: readonly Site[]): Answers;
