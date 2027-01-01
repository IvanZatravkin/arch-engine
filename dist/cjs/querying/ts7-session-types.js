"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.typeGroup = typeGroup;
exports.typeMembers = typeMembers;
exports.signatureParts = signatureParts;
const sync_1 = require("typescript7/sync");
function* typeGroup(checker, type, owned) {
    const [symbol, aliasSymbol, aliasTypeArguments] = yield* (0, sync_1.all)(type.getSymbol.gen(), type.getAliasSymbol.gen(), type.getAliasTypeArguments.gen());
    const constituents = type.isUnionType() || type.isIntersectionType() ? yield* type.getTypes.gen() : [];
    const typeArguments = type.isTypeReference() ? yield* checker.getTypeArguments.gen(type) : [];
    if (symbol)
        owned.add(symbol);
    if (aliasSymbol)
        owned.add(aliasSymbol);
    for (const group of [constituents, typeArguments, aliasTypeArguments]) {
        for (const member of group)
            owned.add(member);
    }
    return {
        isAny: Boolean(type.flags & sync_1.TypeFlags.Any),
        isVoid: Boolean(type.flags & sync_1.TypeFlags.Void),
        isNever: Boolean(type.flags & sync_1.TypeFlags.Never),
        isObject: type.isObjectType(),
        isError: type.isErrorType(),
        symbol, aliasSymbol, constituents, typeArguments, aliasTypeArguments,
    };
}
function* typeMembers(type, owned) {
    const [properties, callSignatures, constructSignatures, stringIndex, numberIndex] = yield* (0, sync_1.all)(type.getProperties.gen(), type.getCallSignatures.gen(), type.getConstructSignatures.gen(), type.getStringIndexType.gen(), type.getNumberIndexType.gen());
    const bases = type.isClassOrInterface() ? (yield* type.getBaseTypes.gen()) ?? [] : [];
    for (const group of [properties, callSignatures, constructSignatures, bases]) {
        for (const member of group)
            owned.add(member);
    }
    if (stringIndex)
        owned.add(stringIndex);
    if (numberIndex)
        owned.add(numberIndex);
    return { bases, properties, callSignatures, constructSignatures, stringIndex, numberIndex };
}
function* signatureParts(signature, owned) {
    const [parameters, returnType] = yield* (0, sync_1.all)(signature.getParameters.gen(), signature.getReturnType.gen());
    for (const parameter of parameters)
        owned.add(parameter);
    owned.add(returnType);
    return { parameters, returnType };
}
