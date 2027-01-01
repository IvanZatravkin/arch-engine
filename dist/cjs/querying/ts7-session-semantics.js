"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.semanticQueries = exports.batched = void 0;
exports.compactEmptyTuples = compactEmptyTuples;
/** Purpose: Batch semantic questions over one native checker, preserving input order and multiplicity. */
const ast_1 = require("typescript7/ast");
const sync_1 = require("typescript7/sync");
const ts7_session_types_1 = require("./ts7-session-types");
// The native printer can split an empty tuple and each tuple wrapping it across lines.
// Only trim the inside edges of these bracket pairs, never literal text or comments.
function compactEmptyTuples(text) {
    if (!/\[[ \t]*[\r\n]/u.test(text))
        return text;
    const scanner = (0, ast_1.createScanner)(true, undefined, text);
    const templateBraces = [];
    const openings = [];
    const gaps = [];
    let inner;
    for (let token = scanner.scan(); token !== ast_1.SyntaxKind.EndOfFile; token = scanner.scan()) {
        const start = scanner.getTokenStart();
        if (token === ast_1.SyntaxKind.PrivateIdentifier && scanner.getTokenEnd() === start)
            token = scanner.reScanHashToken();
        if (token === ast_1.SyntaxKind.CloseBraceToken && templateBraces.pop())
            token = scanner.reScanTemplateToken(false);
        if (token === ast_1.SyntaxKind.OpenBraceToken)
            templateBraces.push(false);
        if (token === ast_1.SyntaxKind.TemplateHead || token === ast_1.SyntaxKind.TemplateMiddle)
            templateBraces.push(true);
        if (token === ast_1.SyntaxKind.OpenBracketToken)
            openings.push(start);
        if (token !== ast_1.SyntaxKind.CloseBracketToken)
            continue;
        const open = openings.pop();
        if (open === undefined)
            continue;
        if (inner && inner.start > open) {
            const prefix = text.slice(open + 1, inner.start);
            const suffix = text.slice(inner.end, start);
            if (!/^\s*(?:readonly\s+)?$/u.test(prefix) || suffix.trim())
                continue;
            const leading = prefix.length - prefix.trimStart().length;
            if (/[\r\n]/u.test(prefix.slice(0, leading)))
                gaps.push([open + 1, open + 1 + leading]);
            if (/[\r\n]/u.test(suffix))
                gaps.push([inner.end, start]);
        }
        else {
            if (text.slice(open + 1, start).trim())
                continue;
            if (scanner.hasPrecedingLineBreak())
                gaps.push([open + 1, start]);
        }
        inner = { start: open, end: scanner.getTokenEnd() };
    }
    let from = 0;
    let result = "";
    for (const [start, end] of gaps.sort(([a], [b]) => a - b)) {
        result += text.slice(from, start);
        from = end;
    }
    return result + text.slice(from);
}
// Each request can itself suspend on further requests (for instance a signature followed by its printer).
const batched = (host, inputs, generate) => {
    const length = inputs.length;
    if (length === 0)
        return [];
    if (length === 1)
        return host.api.batch(generate(inputs[0]));
    const output = [];
    for (let offset = 0; offset < length; offset += 512) {
        const generators = new Array(Math.min(512, length - offset));
        for (let i = 0; i < generators.length; i++)
            generators[i] = generate(inputs[offset + i]);
        output.push(...host.api.batch(...generators));
    }
    return output;
};
exports.batched = batched;
const semanticQueries = (current, validate, owned, resolve) => {
    const memo = (lookup) => {
        const cache = new WeakMap();
        return (inputs) => {
            const host = current();
            const length = inputs.length;
            if (length === 0)
                return [];
            if (length === 1) {
                const key = inputs[0];
                if (cache.has(key))
                    return [cache.get(key)];
                const value = lookup(host, [key])[0];
                if (typeof value === "object" && value !== null)
                    owned.add(value);
                cache.set(key, value);
                return [value];
            }
            const missing = [];
            let seen;
            for (let i = 0; i < length; i++) {
                const key = inputs[i];
                if (cache.has(key))
                    continue;
                if (missing.length === 1 && missing[0] !== key)
                    seen = new Set([missing[0]]);
                if (!seen) {
                    if (missing.length === 0)
                        missing.push(key);
                }
                else if (!seen.has(key)) {
                    seen.add(key);
                    missing.push(key);
                }
            }
            if (missing.length > 0) {
                const values = lookup(host, missing);
                for (let i = 0; i < missing.length; i++) {
                    const value = values[i];
                    if (typeof value === "object" && value !== null)
                        owned.add(value);
                    cache.set(missing[i], value);
                }
            }
            const output = new Array(length);
            for (let i = 0; i < length; i++)
                output[i] = cache.get(inputs[i]);
            return output;
        };
    };
    const check = (handle) => {
        if (!owned.has(handle))
            throw new Error("Compiler handle belongs to a different query session.");
    };
    const nodes = (generate) => memo((host, missing) => {
        missing.forEach(validate);
        return (0, exports.batched)(host, missing, (node) => generate(host, node));
    });
    const byHandle = (generate) => memo((host, missing) => {
        missing.forEach(check);
        return (0, exports.batched)(host, missing, (handle) => generate(host, handle));
    });
    const paired = (checkSecond, generate) => {
        const pairs = new WeakMap();
        return (inputs) => {
            const host = current();
            const missing = [];
            const requested = new Map();
            for (const [first, second] of inputs) {
                check(first);
                checkSecond(second);
                if (pairs.get(first)?.has(second) || requested.get(first)?.has(second))
                    continue;
                requested.set(first, (requested.get(first) ?? new Set()).add(second));
                missing.push([first, second]);
            }
            const answers = (0, exports.batched)(host, missing, ([first, second]) => generate(host, first, second));
            for (const [i, [first, second]] of missing.entries()) {
                pairs.set(first, (pairs.get(first) ?? new WeakMap()).set(second, answers[i]));
            }
            return inputs.map(([first, second]) => pairs.get(first).get(second));
        };
    };
    let warmedSignatures = false;
    let warmedSymbols = false;
    // Resolve one item first so checker caches its well-known id before a batch duplicates the request.
    const batchedWarm = (warmed, setWarmed, host, missing, generate) => {
        if (warmed || missing.length <= 1)
            return (0, exports.batched)(host, missing, generate);
        setWarmed();
        return (0, exports.batched)(host, [missing[0]], generate).concat((0, exports.batched)(host, missing.slice(1), generate));
    };
    const types = nodes(({ checker }, node) => checker.getTypeAtLocation.gen(node));
    const signatureGen = (host, node, fromDecl) => (function* () {
        const signature = fromDecl ? yield* host.checker.getSignatureFromDeclaration.gen(node) : yield* host.checker.getResolvedSignature.gen(node);
        return (yield* host.checker.isUnknownSignature.gen(signature)) ? undefined : signature;
    })();
    const declarationSignatures = memo((host, missing) => {
        missing.forEach(validate);
        return batchedWarm(warmedSignatures, () => { warmedSignatures = true; }, host, missing, (node) => signatureGen(host, node, true));
    });
    return {
        symbols: nodes(({ checker }, node) => checker.getSymbolAtLocation.gen(node)),
        shorthands: nodes(({ checker }, node) => checker.getShorthandAssignmentValueSymbol.gen(node)),
        exportLocalTargets: nodes(({ checker }, node) => checker.getExportSpecifierLocalTargetSymbol.gen(node)),
        moduleSymbols: memo((host, sources) => {
            sources.forEach(validate);
            return (0, exports.batched)(host, sources, (source) => host.checker.getSymbolOfSourceFile.gen(source.fileName));
        }),
        exportsOfModules: byHandle(function* ({ checker }, symbol) {
            const symbols = yield* checker.getExportsOfModule.gen(symbol);
            for (const item of symbols)
                owned.add(item);
            return symbols;
        }),
        symbolDeclarations: memo((_host, symbols) => {
            symbols.forEach(check);
            const answer = resolve(symbols.flatMap((symbol) => symbol.declarations));
            return symbols.map((symbol) => symbol.declarations.map(answer));
        }),
        valueDeclarations: memo((_host, symbols) => {
            symbols.forEach(check);
            const handles = symbols.map((symbol) => symbol.valueDeclaration);
            return handles.map(resolve(handles.filter((handle) => handle !== undefined)));
        }),
        signatureDeclarations: memo((_host, signatures) => {
            signatures.forEach(check);
            const handles = signatures.map((signature) => signature.declaration);
            return handles.map(resolve(handles.filter((handle) => handle !== undefined)));
        }),
        aliases: memo((host, missing) => {
            missing.forEach(check);
            const gen = (symbol) => (function* () {
                if (!(symbol.flags & sync_1.SymbolFlags.Alias))
                    return symbol;
                const target = yield* host.checker.getAliasedSymbol.gen(symbol);
                return (yield* host.checker.isUnknownSymbol.gen(target)) ? undefined : target;
            })();
            if (!warmedSymbols && missing.length > 1) {
                const i = missing.findIndex((symbol) => symbol.flags & sync_1.SymbolFlags.Alias);
                if (i >= 0) {
                    warmedSymbols = true;
                    const [first] = (0, exports.batched)(host, [missing[i]], gen);
                    const rest = (0, exports.batched)(host, missing.filter((_, idx) => idx !== i), gen);
                    rest.splice(i, 0, first);
                    return rest;
                }
            }
            return (0, exports.batched)(host, missing, gen);
        }),
        roots: byHandle(function* ({ checker }, symbol) {
            const roots = yield* checker.getRootSymbols.gen(symbol);
            for (const root of roots)
                owned.add(root);
            return roots;
        }),
        resolvedSignatures: memo((host, missing) => {
            missing.forEach(validate);
            return batchedWarm(warmedSignatures, () => { warmedSignatures = true; }, host, missing, (node) => signatureGen(host, node, false));
        }),
        declarationSignatures,
        types,
        typeGroups: byHandle(({ checker }, type) => (0, ts7_session_types_1.typeGroup)(checker, type, owned)),
        typeMembers: byHandle((_host, type) => (0, ts7_session_types_1.typeMembers)(type, owned)),
        signatureParts: byHandle((_host, signature) => (0, ts7_session_types_1.signatureParts)(signature, owned)),
        awaitedTypes: byHandle(({ checker }, type) => checker.getAwaitedType.gen(type)),
        nonNullableTypes: byHandle(({ checker }, type) => checker.getNonNullableType.gen(type)),
        symbolTypesAt: paired(validate, function* ({ checker }, symbol, node) {
            const type = yield* checker.getTypeOfSymbolAtLocation.gen(symbol, node);
            owned.add(type);
            return type;
        }),
        formatTypeAt: paired(validate, function* ({ checker }, type, node) {
            let flags = sync_1.TypeFormatFlags.NoTruncation | sync_1.TypeFormatFlags.UseTypeOfFunction |
                sync_1.TypeFormatFlags.UseFullyQualifiedType | sync_1.TypeFormatFlags.WriteTypeArgumentsOfSignature;
            if (node.kind === ast_1.SyntaxKind.TypeAliasDeclaration)
                flags |= sync_1.TypeFormatFlags.InTypeAlias;
            return compactEmptyTuples(yield* checker.typeToString.gen(type, node, flags));
        }),
        formatTypes: memo((host, missing) => {
            const answers = types(missing);
            return (0, exports.batched)(host, missing.map((node, i) => ({ node, type: answers[i] })), ({ node, type }) => host.checker.typeToString.gen(type, node, sync_1.TypeFormatFlags.NoTruncation)).map(compactEmptyTuples);
        }),
        formatSignatures: memo((host, missing) => {
            const answers = declarationSignatures(missing);
            return (0, exports.batched)(host, missing.map((node, i) => ({ node, signature: answers[i] })), function* ({ node, signature }) {
                if (signature === undefined)
                    return undefined;
                const rendered = yield* host.checker.signatureToSignatureDeclaration.gen(signature, ast_1.SyntaxKind.FunctionType, node, sync_1.NodeBuilderFlags.NoTruncation | sync_1.NodeBuilderFlags.AllowEmptyTuple);
                return rendered === undefined ? undefined : compactEmptyTuples(yield* host.api.printer.printNode.gen(rendered));
            });
        }),
        diagnostics: memo((host, missing) => {
            missing.forEach(validate);
            return (0, exports.batched)(host, missing, (source) => host.program.getSemanticDiagnostics.gen(source.fileName));
        }),
        assignable: paired(check, ({ checker }, source, target) => checker.isTypeAssignableTo.gen(source, target)),
    };
};
exports.semanticQueries = semanticQueries;
