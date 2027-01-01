/** Purpose: Expand just the requested frontier of the type graph in a single session. */
import type { Node } from "typescript7/ast";
import { type APIRequestGenerator, type Checker, type Signature, type Symbol as CompilerSymbol, type Type } from "typescript7/sync";
export type SymbolLocation = readonly [CompilerSymbol, Node];
export type TypeLocation = readonly [Type, Node];
export interface TypeGroup {
    readonly isAny: boolean;
    readonly isVoid: boolean;
    readonly isNever: boolean;
    readonly isObject: boolean;
    readonly isError: boolean;
    readonly symbol: CompilerSymbol | undefined;
    readonly aliasSymbol: CompilerSymbol | undefined;
    readonly constituents: readonly Type[];
    readonly typeArguments: readonly Type[];
    readonly aliasTypeArguments: readonly Type[];
}
export interface TypeMembers {
    readonly bases: readonly Type[];
    readonly properties: readonly CompilerSymbol[];
    readonly callSignatures: readonly Signature[];
    readonly constructSignatures: readonly Signature[];
    readonly stringIndex: Type | undefined;
    readonly numberIndex: Type | undefined;
}
export interface SignatureParts {
    readonly parameters: readonly CompilerSymbol[];
    readonly returnType: Type;
}
export declare function typeGroup(checker: Checker, type: Type, owned: WeakSet<object>): APIRequestGenerator<TypeGroup>;
export declare function typeMembers(type: Type, owned: WeakSet<object>): APIRequestGenerator<TypeMembers>;
export declare function signatureParts(signature: Signature, owned: WeakSet<object>): APIRequestGenerator<SignatureParts>;
