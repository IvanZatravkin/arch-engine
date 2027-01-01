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
exports.batch = batch;
exports.paired = paired;
exports.querySites = querySites;
/** Purpose: Materialize lookup answers before either relation projection reads an occurrence. */
const astNs = __importStar(require("typescript7/ast"));
const sync_1 = require("typescript7/sync");
const ts7_session_1 = require("../ts7-session");
const ts7_session_semantics_1 = require("../ts7-session-semantics");
const sites_1 = require("./sites");
const { isElementAccessExpression, isShorthandPropertyAssignment } = astNs;
function batch(session, inputs, operation) {
    return (0, ts7_session_semantics_1.batched)((0, ts7_session_1.hostForSession)(session), inputs, operation);
}
function paired(keys, values) {
    return new Map(keys.map((key, i) => [key, values[i]]));
}
function exportTables(session, sources) {
    const symbols = session.moduleSymbols(sources);
    const modules = symbols.filter((symbol) => symbol !== undefined);
    const tables = paired(modules, session.exportsOfModules(modules));
    return paired(sources, symbols.map((symbol) => symbol ? tables.get(symbol) : []));
}
function propertySymbols(session, sites) {
    const { checker } = (0, ts7_session_1.hostForSession)(session);
    const keyed = sites.filter((site) => site.property !== undefined);
    const types = session.types(keyed.map((site) => site.property.source));
    const queries = new Map();
    const ids = keyed.map((site, i) => {
        const type = types[i];
        const key = site.property.key;
        const id = `${type.id}:${key}`;
        queries.set(id, { type, key });
        return id;
    });
    const results = batch(session, [...queries.values()], function* ({ type, key }) {
        const definite = yield* checker.getNonNullableType.gen(type);
        return yield* checker.getPropertyOfType.gen(definite, key);
    });
    const byId = paired([...queries.keys()], results);
    return paired(keyed, ids.map((id) => byId.get(id)));
}
// A selected overload only describes the checked invocation. A union of callable values can
// point at several implementations, including anonymous functions returned by a factory.
function signatureAlternatives(session, calls) {
    const { checker } = (0, ts7_session_1.hostForSession)(session);
    const types = session.types(calls.map((site) => site.operand));
    const queries = new Map();
    const keys = calls.map((site, i) => {
        const type = types[i];
        const kind = site.kind === "construct" ? sync_1.SignatureKind.Construct : sync_1.SignatureKind.Call;
        const key = `${type.id}:${kind}`;
        if ((0, sync_1.isUnionType)(type) || isElementAccessExpression(site.operand))
            queries.set(key, { type, kind });
        return key;
    });
    const results = batch(session, [...queries.values()], function* ({ type, kind }) {
        const branches = (0, sync_1.isUnionType)(type) ? yield* type.getTypes.gen() : [type];
        const handles = [];
        for (const branch of branches) {
            const signatures = yield* checker.getSignaturesOfType.gen(branch, kind);
            for (const signature of signatures)
                handles.push(signature.declaration);
        }
        return handles;
    });
    const byKey = paired([...queries.keys()], results);
    return paired(calls, keys.map((key) => byKey.get(key) ?? []));
}
function querySites(session, index, sites) {
    const tables = exportTables(session, index.sources);
    const operands = [...new Set(sites.flatMap(({ operand }) => [operand, (0, sites_1.accessRoot)(operand)]))];
    const shorthand = operands.filter(isShorthandPropertyAssignment);
    const ordinary = operands.filter((node) => !isShorthandPropertyAssignment(node));
    const symbols = paired(ordinary, session.symbols(ordinary));
    const values = session.shorthands(shorthand);
    for (const [i, node] of shorthand.entries())
        symbols.set(node, values[i]);
    const properties = propertySymbols(session, sites);
    (0, ts7_session_1.registerSessionSymbols)(session, [...properties.values()]);
    const queried = [...new Set([...symbols.values(), ...properties.values(), ...[...tables.values()].flat()])]
        .filter((item) => item !== undefined);
    const aliases = paired(queried, session.aliases(queried));
    const targets = new Map();
    for (const site of sites) {
        const raw = properties.get(site) ?? symbols.get(site.operand);
        targets.set(site, raw ? aliases.get(raw) : undefined);
    }
    const used = [...new Set(targets.values())].filter((item) => item !== undefined);
    const roots = paired(used, session.roots(used));
    const calls = sites.filter((site) => site.kind === "call" || site.kind === "construct");
    const nodes = calls.map((site) => site.node);
    const signatures = session.resolvedSignatures(nodes);
    const alternatives = signatureAlternatives(session, calls);
    const handles = new Set();
    const allSymbols = new Set([...queried, ...aliases.values(), ...[...roots.values()].flat()]);
    for (const symbol of allSymbols) {
        if (!symbol)
            continue;
        if (symbol.valueDeclaration)
            handles.add(symbol.valueDeclaration);
        for (const handle of symbol.declarations)
            handles.add(handle);
    }
    for (const signature of signatures)
        if (signature?.declaration)
            handles.add(signature.declaration);
    for (const group of alternatives.values())
        for (const handle of group)
            if (handle)
                handles.add(handle);
    const resolve = (0, ts7_session_1.handlesForSession)(session)([...handles]);
    const partial = new Set();
    for (const symbol of allSymbols) {
        if (symbol && ((symbol.valueDeclaration && !resolve(symbol.valueDeclaration)) ||
            symbol.declarations.some((handle) => !resolve(handle))))
            partial.add(symbol);
    }
    const incomplete = new Set();
    if (partial.size) {
        for (const site of sites) {
            const raw = properties.get(site) ?? symbols.get(site.operand);
            const target = targets.get(site);
            if ((raw && partial.has(raw)) || (target && (partial.has(target) ||
                roots.get(target)?.some((root) => partial.has(root)))))
                incomplete.add(site);
        }
    }
    const selected = paired(nodes, signatures.map((signature, i) => {
        const node = resolve(signature?.declaration);
        if (signature?.declaration && !node)
            incomplete.add(calls[i]);
        return node;
    }));
    const candidates = paired(calls, calls.map((site) => {
        const resolved = alternatives.get(site).map(resolve);
        if (resolved.includes(undefined))
            incomplete.add(site);
        return [...new Set(resolved.filter((node) => node !== undefined))];
    }));
    return {
        isLibrary: session.isLibrary, symbols, targets, aliases, roots, exports: tables,
        selected, alternatives: candidates, incomplete,
        declarations: (symbol) => symbol?.declarations.flatMap((handle) => resolve(handle) ?? []) ?? [],
        value: (symbol) => resolve(symbol?.valueDeclaration),
    };
}
