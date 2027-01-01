"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.createSiteResolution = exports.toDeclarationRef = exports.sourceKindOf = void 0;
exports.dynamicCalls = dynamicCalls;
exports.originFor = originFor;
exports.resolvedTarget = resolvedTarget;
/** Purpose: Separate the checker-selected signature from proof of a unique declaration. */
const astNs = __importStar(require("typescript7/ast"));
const sync_1 = require("typescript7/sync");
const semantics_1 = require("./semantics");
const sites_1 = require("./sites");
const { isAccessorDeclaration, isBlock, isCallExpression, isComputedPropertyName, isElementAccessExpression, isFunctionDeclaration, isFunctionLikeDeclaration, isFunctionTypeNode, isIdentifier, isInterfaceDeclaration, isMethodDeclaration, isMethodSignatureDeclaration, isNumericLiteral, isObjectLiteralExpression, isPropertyAssignment, isPropertyDeclaration, isPropertySignatureDeclaration, isReturnStatement, isShorthandPropertyAssignment, isSpreadAssignment, isStringLiteralLikeNode, isVariableDeclaration, } = astNs;
const keyLiteral = (type) => (0, sync_1.isStringLiteralType)(type) || (0, sync_1.isNumberLiteralType)(type);
function dynamicCalls(session, sites) {
    const keys = new Map();
    for (const site of sites) {
        if (site.kind !== "call" && site.kind !== "construct")
            continue;
        if (isElementAccessExpression(site.operand) && !(0, sites_1.literalKey)(site.operand)) {
            keys.set(site, site.operand.argumentExpression);
        }
    }
    const types = session.types([...keys.values()]);
    const unions = [...new Set(types.filter(sync_1.isUnionType))];
    const branches = (0, semantics_1.paired)(unions, (0, semantics_1.batch)(session, unions, (type) => type.getTypes.gen()));
    const dynamic = new Map();
    for (const [i, site] of [...keys.keys()].entries()) {
        const type = types[i];
        if (keyLiteral(type))
            continue;
        const parts = (0, sync_1.isUnionType)(type) && branches.get(type);
        dynamic.set(site, parts && parts.every(keyLiteral) ? { names: new Set(parts.map((part) => String(part.value))) } : {});
    }
    return dynamic;
}
// Follow checked value bindings, including imported names and shorthand properties.
// The source of each candidate must be recoverable even if the initializer has a wider annotation.
function initializerOf(input, answers) {
    const seen = new Set();
    let node = (0, sites_1.operandOf)(input);
    while (!seen.has(node)) {
        seen.add(node);
        if (isFunctionLikeDeclaration(node) || isObjectLiteralExpression(node) || isCallExpression(node))
            return node;
        if (isVariableDeclaration(node) || isPropertyAssignment(node) || isPropertyDeclaration(node)) {
            if (!node.initializer)
                return undefined;
            node = (0, sites_1.operandOf)(node.initializer);
            continue;
        }
        const symbol = answers.symbols.get(node);
        const value = symbol && answers.value(answers.aliases.get(symbol));
        if (!value)
            return undefined;
        node = value;
    }
    return undefined;
}
function libraryInput(call, method, answers) {
    if (!call || !isCallExpression(call))
        return undefined;
    const signature = answers.selected.get(call);
    if (!signature || !isMethodSignatureDeclaration(signature) || !isIdentifier(signature.name) ||
        signature.name.text !== method || !isInterfaceDeclaration(signature.parent) ||
        !answers.isLibrary(signature.getSourceFile()))
        return undefined;
    const owner = signature.parent.name.text;
    if (method === "flatMap" ? owner !== "Array" && owner !== "ReadonlyArray" : owner !== "ObjectConstructor")
        return undefined;
    return call.arguments[0];
}
function mapperResult(callback) {
    if (!callback || !isFunctionLikeDeclaration(callback) || !callback.body)
        return undefined;
    const body = callback.body;
    if (!isBlock(body))
        return body;
    const [statement] = body.statements;
    return body.statements.length === 1 && statement && isReturnStatement(statement) ? statement.expression : undefined;
}
// Object.fromEntries can erase individual function identities when several
// dictionaries have structurally compatible values. The mapper's property
// access still carries the checked roots for each contributing dictionary.
function registryEntries(operand, answers, key) {
    if (!isElementAccessExpression(operand))
        return [];
    const registry = initializerOf(operand.expression, answers);
    if (registry && isObjectLiteralExpression(registry))
        return literalEntries(registry, answers, key);
    const rows = libraryInput(registry, "fromEntries", answers);
    if (!rows)
        return [];
    let pairs = initializerOf(rows, answers);
    const mapper = libraryInput(pairs, "flatMap", answers);
    if (mapper) {
        const result = mapperResult(initializerOf(mapper, answers));
        if (!result)
            return [];
        pairs = initializerOf(result, answers);
    }
    const input = libraryInput(pairs, "entries", answers);
    if (!input)
        return [];
    const source = (0, sites_1.operandOf)(input);
    const raw = answers.symbols.get(source);
    const symbol = raw && answers.aliases.get(raw);
    const candidates = [source];
    if (symbol) {
        candidates.push(...answers.declarations(symbol));
        for (const root of answers.roots.get(symbol) ?? [])
            candidates.push(...answers.declarations(root));
    }
    const dictionaries = new Set();
    for (const candidate of candidates) {
        const value = initializerOf(candidate, answers);
        if (value && isObjectLiteralExpression(value))
            dictionaries.add(value);
    }
    return [...dictionaries].flatMap((object) => literalEntries(object, answers, key));
}
function literalEntries(object, answers, key) {
    const pending = [...object.properties];
    const seen = new Set([object]);
    const assigned = new Set();
    const nodes = [];
    // Read right to left so a later explicit key overrides an earlier spread.
    while (pending.length) {
        const property = pending.pop();
        if (isSpreadAssignment(property)) {
            const spread = initializerOf(property.expression, answers);
            if (spread && isObjectLiteralExpression(spread) && !seen.has(spread)) {
                seen.add(spread);
                for (const field of spread.properties)
                    pending.push(field);
            }
            continue;
        }
        const name = isComputedPropertyName(property.name) ? (0, sites_1.operandOf)(property.name.expression) : property.name;
        if ((!isComputedPropertyName(property.name) && isIdentifier(name)) ||
            isStringLiteralLikeNode(name) || isNumericLiteral(name)) {
            if (assigned.has(name.text) || (key.names && !key.names.has(name.text)))
                continue;
            assigned.add(name.text);
        }
        const entry = initializerOf(property, answers);
        if (entry && isFunctionLikeDeclaration(entry) && !isAccessorDeclaration(entry))
            nodes.push(entry);
    }
    return nodes;
}
const hasBody = (node) => isFunctionLikeDeclaration(node) && Boolean(node.body);
function signatureIdentity(node, index) {
    // Coalesce overload signatures on one named declaration while retaining anonymous occurrences.
    const ref = index.declarationAt(node);
    return ref && !hasBody(node) &&
        (isFunctionDeclaration(node) || isMethodDeclaration(node) || isMethodSignatureDeclaration(node))
        ? `${ref.file}\0${ref.kind}\0${ref.qualifiedName}` : node;
}
function originFor(site, answers, index, dynamic) {
    const symbol = answers.targets.get(site);
    const selected = answers.selected.get(site.node);
    const declarations = answers.declarations(symbol);
    const roots = symbol ? answers.roots.get(symbol) ?? [] : [];
    const inherited = roots.flatMap((root) => answers.declarations(root));
    const origins = new Set([...declarations, ...inherited]);
    const value = answers.value(symbol);
    if (value)
        origins.add(value);
    const alternatives = answers.alternatives.get(site) ?? [];
    const mixed = new Set(alternatives.map((node) => signatureIdentity(node, index))).size > 1;
    const many = roots.length > 1 && origins.size > 1;
    const literal = [...origins].some((node) => isPropertyAssignment(node) || isShorthandPropertyAssignment(node));
    const incomplete = answers.incomplete.has(site);
    const ambiguous = incomplete || dynamic || many || mixed || (literal && origins.size > 1);
    const target = declarations.find(hasBody) ?? value ?? selected ?? declarations[0] ?? inherited[0];
    if (ambiguous) {
        const candidates = new Set([...origins, ...alternatives]);
        if (selected)
            candidates.add(selected);
        if (dynamic)
            for (const node of registryEntries(site.operand, answers, dynamic))
                candidates.add(node);
        return {
            selected, candidates: [...candidates],
            reason: incomplete ? "A declaration is unavailable, so a unique implementation cannot be established." :
                dynamic ? "The computed key does not identify a unique implementation." :
                    "Multiple declaration origins are possible at this site.",
        };
    }
    // A call can borrow another property's signature through an indexed access type.
    // The operand's symbol must independently identify that same member.
    if (site.kind === "call" && target && isFunctionTypeNode(target) &&
        isPropertySignatureDeclaration(target.parent) && target.parent.type === target) {
        if (origins.size === 1 && origins.has(target.parent))
            return { selected, target: target.parent };
        return { selected, target, reason: "The selected signature does not establish a unique property declaration." };
    }
    if (target && !index.declarationAt(target) && literal) {
        return { selected, target, candidates: [...origins], reason: "The object literal property has no named declaration." };
    }
    return { selected, target };
}
const sourceKindOf = (kind) => kind === "method" || kind === "constructor" || kind === "property" ? "member" : kind;
exports.sourceKindOf = sourceKindOf;
const toDeclarationRef = ({ file, name, kind, qualifiedName }) => ({
    filePath: file, kind: (0, exports.sourceKindOf)(kind), name, ...(qualifiedName === name ? {} : { qualifiedName }),
});
exports.toDeclarationRef = toDeclarationRef;
const createSiteResolution = (index, sites, answers, dynamic) => ({
    index, answers, sitesByNode: new Map(sites.map((site) => [site.node, site])), dynamic,
});
exports.createSiteResolution = createSiteResolution;
function resolvedTarget(node, { index, answers, sitesByNode, dynamic }) {
    const site = sitesByNode.get(node);
    if (!site)
        return undefined;
    const origin = originFor(site, answers, index, dynamic.get(site));
    return origin.reason ? undefined : origin.target;
}
