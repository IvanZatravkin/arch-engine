"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.createTs7Resolver = void 0;
/** Purpose: Use TS7's actual per-usage mode for both package fallback and graph targets. */
const node_path_1 = __importDefault(require("node:path"));
const ast_1 = require("typescript7/ast");
const sync_1 = require("typescript7/sync");
const ts7_resolution_plan_1 = require("./ts7-resolution-plan");
const ts7_resolution_targets_1 = require("./ts7-resolution-targets");
const ts7_resolution_workspace_1 = require("./ts7-resolution-workspace");
const keyOf = (name, directory, mode) => JSON.stringify([node_path_1.default.normalize(directory), name, mode ?? sync_1.ModuleKind.None]);
const resolutionMode = (mode) => mode === sync_1.ModuleKind.CommonJS || mode === sync_1.ModuleKind.ESNext ? mode : sync_1.ModuleKind.None;
const capturedLookup = (api, snapshot, files, bytes, options, missing, create, limits, dependencies) => {
    const native = create(options);
    const workspace = (0, ts7_resolution_workspace_1.workspaceLookup)(api, snapshot, files, bytes, options, create);
    const decisions = new Map();
    const direct = new Map();
    const prime = (requests) => {
        const pending = new Map();
        for (const request of requests) {
            const key = keyOf(request.name, request.directory, request.mode);
            if (!decisions.has(key) && !direct.has(key))
                pending.set(key, request);
        }
        const unique = [...pending];
        for (let index = 0; index < unique.length; index += 512) {
            const batch = unique.slice(index, index + 512);
            const answers = api.batch(...batch.map(([, { name, directory, mode }]) => native.resolveModuleName.gen(name, directory, mode, { snapshot })));
            // This cache is optional. A partial batch must fall back to per-key lookup.
            if (answers.length === batch.length)
                batch.forEach(([key], i) => direct.set(key, answers[i].resolvedModule));
        }
    };
    const lookup = (name, directory, mode) => {
        const key = keyOf(name, directory, mode);
        const previous = decisions.get(key);
        if (previous !== undefined)
            return previous;
        const resolve = (specifier) => native.resolveModuleName(specifier, directory, mode, { snapshot }).resolvedModule;
        const original = direct.has(key) ? direct.get(key) : resolve(name);
        direct.delete(key);
        let resolved = original;
        let target;
        const plain = (0, ts7_resolution_plan_1.plainName)(name);
        if (resolved === undefined && plain !== name) {
            // A resource can itself contain '?' or '#', even when it has no compiler binding.
            const literal = missing(name, directory);
            if (literal.state === "internal" || literal.state === "uncaptured")
                target = literal;
            else
                resolved = resolve(plain);
        }
        if (resolved === undefined && plain === name) {
            const member = workspace(name, directory, mode);
            resolved = member?.resolved;
            target = member?.target;
        }
        if (resolved !== undefined && !bytes.has(resolved.resolvedFileName) && !dependencies?.materialize(resolved.resolvedFileName)) {
            resolved = undefined;
            target = { state: "local-missing", reason: "module is outside the captured sources" };
        }
        const override = original?.resolvedFileName !== resolved?.resolvedFileName || target !== undefined;
        const decision = { override, resolved, target: resolved ? undefined : target ?? missing(plain, directory) };
        decisions.set(key, decision);
        return decision;
    };
    const targetOf = (resolved) => {
        const name = resolved.resolvedFileName;
        if (bytes.has(name))
            return (0, ts7_resolution_targets_1.capturedTarget)(files, name);
        const logical = dependencies?.materialize(name);
        if (logical === undefined)
            return { state: "local-missing", reason: "module is outside the captured sources" };
        const file = files.relative(logical);
        return { state: "external", ...(file === undefined ? {} : { file }) };
    };
    const installed = files.provenance.dependencyTypes === "installed";
    const seen = new Set();
    const installedMisses = new Map();
    const report = (file, detail, unavailable) => {
        const key = JSON.stringify([file, detail]);
        if (seen.has(key))
            return;
        seen.add(key);
        const limit = { file, detail };
        limits.push(limit);
        if (unavailable !== undefined)
            installedMisses.set(limit, JSON.stringify([file, unavailable]));
    };
    // Keep raw compiler misses for direct host readers. An unresolved external site already
    // carries its own type-only flag and traversal scope, unlike the file-wide warning.
    const limitsFor = (imports) => {
        if (!installedMisses.size || !imports?.length)
            return limits;
        const sites = new Set(imports.filter((site) => site.unresolved)
            .map(({ consumer, specifier }) => JSON.stringify([consumer, specifier])));
        return limits.filter((limit) => {
            const key = installedMisses.get(limit);
            return key === undefined || !sites.has(key);
        });
    };
    const unresolved = (file, name, directory, planned) => {
        const target = planned.target ?? missing(name, directory);
        if (target.reason?.startsWith("conflicting") || target.reason?.startsWith("ambiguous workspace"))
            report(file, target.reason);
        if (installed && (target.state === "unclassified" || (target.state === "external" && target.reason !== "Node built-in"))) {
            report(file, `Installed dependency '${name}' is unavailable in the captured compiler inputs.`, name);
        }
        return target;
    };
    return { lookup, prime, targetOf, unresolved, report, limitsFor };
};
const entries = (source) => {
    const ambient = new Set(source.ambientModuleNames);
    return [...source.imports, ...source.moduleAugmentations].filter(ast_1.isStringLiteralLikeNode)
        .filter((literal) => literal.pos >= 0 && literal.end > literal.pos && !ambient.has(literal.text));
};
const graphTargets = (api, files, plan, program, sources, moduleResolver, snapshot) => {
    const targets = new WeakMap();
    const observe = (literal, mode, final) => {
        const source = literal.getSourceFile().fileName;
        const file = files.relative(source);
        const directory = node_path_1.default.dirname(source);
        const name = literal.text;
        const planned = plan.lookup(name, directory, resolutionMode(mode));
        if (planned.resolved?.resolvedFileName !== final?.resolvedFileName) {
            const candidates = [planned.resolved, final].flatMap((hit) => hit === undefined ? [] : [files.relative(hit.resolvedFileName) ?? hit.resolvedFileName]);
            const reason = `Conflicting module resolutions for '${name}' in mode ${mode}.`;
            plan.report(file, reason);
            return { state: "local-missing", reason, candidates };
        }
        if (final !== undefined)
            return plan.targetOf(final);
        return plan.unresolved(file, name, directory, planned);
    };
    // The native import list already contains mode-sensitive usage nodes. No second syntax walk is needed.
    const imports = [...sources.values()].flatMap(entries);
    for (let index = 0; index < imports.length; index += 512) {
        const batch = imports.slice(index, index + 512);
        const modes = api.batch(...batch.map((node) => program.getModeForUsageLocation.gen(node.getSourceFile().fileName, node)));
        const resolved = api.batch(...batch.map((node) => program.getResolvedModuleFromModuleSpecifier.gen(node, node.getSourceFile().fileName)));
        if (modes.length !== batch.length || resolved.length !== batch.length) {
            for (const node of batch) {
                const file = files.relative(node.getSourceFile().fileName);
                const reason = "The compiler's module resolution batch does not align with its usage sites.";
                plan.report(file, reason);
                targets.set(node, { state: "local-missing", reason });
            }
            continue;
        }
        plan.prime(batch.map((node, i) => ({
            name: node.text, directory: node_path_1.default.dirname(node.getSourceFile().fileName), mode: resolutionMode(modes[i]),
        })));
        batch.forEach((literal, i) => targets.set(literal, observe(literal, modes[i], resolved[i])));
    }
    return (literal) => {
        if (!(0, ast_1.isStringLiteralLikeNode)(literal))
            return { state: "dynamic", reason: "non-literal module specifier" };
        const previous = targets.get(literal);
        if (previous !== undefined)
            return previous;
        const owner = literal.getSourceFile();
        if (owner.ambientModuleNames.includes(literal.text)) {
            return { state: "unclassified", reason: "declared ambient module" };
        }
        const source = owner.fileName;
        const parent = literal.parent;
        // TS require and relative imports inside ambient modules can be absent from the program's usage list.
        const requireCall = parent && (0, ast_1.isCallExpression)(parent) && (0, ast_1.isIdentifier)(parent.expression) && parent.expression.text === "require";
        const mode = requireCall ? sync_1.ModuleKind.CommonJS : program.getModeForUsageLocation(source, literal);
        const ambient = (0, ast_1.findAncestor)(literal, (node) => (0, ast_1.isModuleDeclaration)(node) && (0, ast_1.isStringLiteralLikeNode)(node.name));
        const result = requireCall || ambient
            ? moduleResolver.resolveModuleName(literal.text, node_path_1.default.dirname(source), resolutionMode(mode), { snapshot }).resolvedModule
            : program.getResolvedModuleFromModuleSpecifier(literal, source);
        const target = observe(literal, mode, result);
        targets.set(literal, target);
        return target;
    };
};
const createTs7Resolver = (api, snapshot, files, bytes, options, baseUrl, dispose, dependencies) => {
    const create = (opts) => {
        const resolver = api.createModuleResolver(opts);
        dispose(() => resolver.dispose());
        return resolver;
    };
    const candidates = (0, ts7_resolution_plan_1.candidateImports)(bytes);
    const effective = (0, ts7_resolution_plan_1.lookupOptions)(options, baseUrl, candidates);
    const missing = (0, ts7_resolution_targets_1.missingTarget)(files, bytes, options, baseUrl);
    const limits = [];
    const plan = capturedLookup(api, snapshot, files, bytes, effective, missing, create, limits, dependencies);
    const entries = (0, ts7_resolution_plan_1.staticEntries)(candidates, plan.prime, plan.lookup);
    const moduleResolver = api.createModuleResolver(effective, { moduleResolutions: { fallback: "resolve", entries } });
    dispose(() => moduleResolver.dispose());
    return {
        options: effective, moduleResolver, limits, limitsFor: plan.limitsFor,
        bind: (program, sources) => graphTargets(api, files, plan, program, sources, moduleResolver, snapshot),
        resolveFrom(file, name, mode) {
            const source = node_path_1.default.resolve(files.root, file);
            if (!bytes.has(source))
                throw new Error(`Module consumer is outside the capture: ${file}`);
            const directory = node_path_1.default.dirname(source);
            const planned = plan.lookup(name, directory, mode);
            return planned.resolved ? plan.targetOf(planned.resolved) : plan.unresolved(files.relative(source), name, directory, planned);
        },
    };
};
exports.createTs7Resolver = createTs7Resolver;
