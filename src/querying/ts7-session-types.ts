/** Purpose: Expand just the requested frontier of the type graph in a single session. */
import type { Node } from "typescript7/ast";
import {
  all, TypeFlags, type APIRequestGenerator, type Checker, type Signature, type Symbol as CompilerSymbol, type Type,
} from "typescript7/sync";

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

export function* typeGroup(checker: Checker, type: Type, owned: WeakSet<object>): APIRequestGenerator<TypeGroup> {
  const [symbol, aliasSymbol, aliasTypeArguments] = yield* all(
    type.getSymbol.gen(), type.getAliasSymbol.gen(), type.getAliasTypeArguments.gen(),
  );
  const constituents = type.isUnionType() || type.isIntersectionType() ? yield* type.getTypes.gen() : [];
  const typeArguments = type.isTypeReference() ? yield* checker.getTypeArguments.gen(type) : [];
  if (symbol) owned.add(symbol);
  if (aliasSymbol) owned.add(aliasSymbol);
  for (const group of [constituents, typeArguments, aliasTypeArguments]) {
    for (const member of group) owned.add(member);
  }
  return {
    isAny: Boolean(type.flags & TypeFlags.Any),
    isVoid: Boolean(type.flags & TypeFlags.Void),
    isNever: Boolean(type.flags & TypeFlags.Never),
    isObject: type.isObjectType(),
    isError: type.isErrorType(),
    symbol, aliasSymbol, constituents, typeArguments, aliasTypeArguments,
  };
}

export function* typeMembers(type: Type, owned: WeakSet<object>): APIRequestGenerator<TypeMembers> {
  const [properties, callSignatures, constructSignatures, stringIndex, numberIndex] = yield* all(
    type.getProperties.gen(), type.getCallSignatures.gen(), type.getConstructSignatures.gen(),
    type.getStringIndexType.gen(), type.getNumberIndexType.gen(),
  );
  const bases = type.isClassOrInterface() ? (yield* type.getBaseTypes.gen()) ?? [] : [];
  for (const group of [properties, callSignatures, constructSignatures, bases]) {
    for (const member of group) owned.add(member);
  }
  if (stringIndex) owned.add(stringIndex);
  if (numberIndex) owned.add(numberIndex);
  return { bases, properties, callSignatures, constructSignatures, stringIndex, numberIndex };
}

export function* signatureParts(signature: Signature, owned: WeakSet<object>): APIRequestGenerator<SignatureParts> {
  const [parameters, returnType] = yield* all(signature.getParameters.gen(), signature.getReturnType.gen());
  for (const parameter of parameters) owned.add(parameter);
  owned.add(returnType);
  return { parameters, returnType };
}
