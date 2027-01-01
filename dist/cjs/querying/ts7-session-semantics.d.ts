/** Purpose: Batch semantic questions over one native checker, preserving input order and multiplicity. */
import { type Node, type SourceFile } from "typescript7/ast";
import { type APIRequestGenerator, type Diagnostic, type Signature, type Symbol as CompilerSymbol, type Type } from "typescript7/sync";
import type { Ts7Host } from "./ts7-host";
import type { handleResolver } from "./ts7-session-handles";
import { type SignatureParts, type SymbolLocation, type TypeGroup, type TypeLocation, type TypeMembers } from "./ts7-session-types";
export type { CompilerSymbol, Type as CompilerType, Signature as CompilerSignature, Diagnostic as CompilerDiagnostic, SignatureParts, SymbolLocation, TypeGroup, TypeLocation, TypeMembers, };
type Batch<Input, Result> = (items: readonly Input[]) => readonly Result[];
export declare function compactEmptyTuples(text: string): string;
export interface SemanticQueries {
    readonly symbols: Batch<Node, CompilerSymbol | undefined>;
    readonly aliases: Batch<CompilerSymbol, CompilerSymbol | undefined>;
    readonly roots: Batch<CompilerSymbol, readonly CompilerSymbol[]>;
    readonly shorthands: Batch<Node, CompilerSymbol | undefined>;
    readonly exportLocalTargets: Batch<Node, CompilerSymbol | undefined>;
    readonly moduleSymbols: Batch<SourceFile, CompilerSymbol | undefined>;
    readonly exportsOfModules: Batch<CompilerSymbol, readonly CompilerSymbol[]>;
    /** Each missing handle keeps its own slot. Only a genuine empty declaration list produces []. */
    readonly symbolDeclarations: Batch<CompilerSymbol, readonly (Node | undefined)[]>;
    readonly valueDeclarations: Batch<CompilerSymbol, Node | undefined>;
    readonly signatureDeclarations: Batch<Signature, Node | undefined>;
    readonly resolvedSignatures: Batch<Node, Signature | undefined>;
    readonly declarationSignatures: Batch<Node, Signature | undefined>;
    readonly types: Batch<Node, Type>;
    readonly typeGroups: Batch<Type, TypeGroup>;
    readonly typeMembers: Batch<Type, TypeMembers>;
    readonly signatureParts: Batch<Signature, SignatureParts>;
    readonly awaitedTypes: Batch<Type, Type | undefined>;
    readonly nonNullableTypes: Batch<Type, Type>;
    readonly symbolTypesAt: Batch<SymbolLocation, Type>;
    readonly formatTypeAt: Batch<TypeLocation, string>;
    readonly formatTypes: Batch<Node, string>;
    readonly formatSignatures: Batch<Node, string | undefined>;
    readonly diagnostics: Batch<SourceFile, readonly Diagnostic[]>;
    readonly assignable: Batch<readonly [Type, Type], boolean>;
}
export declare const batched: <A, B>(host: Ts7Host, inputs: readonly A[], generate: (input: A) => APIRequestGenerator<B>) => B[];
export declare const semanticQueries: (current: () => Ts7Host, validate: (node: Node) => void, owned: WeakSet<object>, resolve: ReturnType<typeof handleResolver>) => SemanticQueries;
