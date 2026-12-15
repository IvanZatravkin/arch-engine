"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.topLevelModule = exports.hierarchyFindings = void 0;
/** Purpose: Enforce consumer-selected runtime branch ownership and public child surfaces. */
const node_path_1 = __importDefault(require("node:path"));
const core_1 = require("../core");
const querying_1 = require("../querying");
const branchDerivations = ["directory", "top-level-module"];
const within = (value, directory) => value === directory || value.startsWith(`${directory}/`);
const immediateChild = (root, directory) => {
    if (!within(directory, root) || directory === root)
        return undefined;
    return directory.slice(root.length + 1).split("/")[0];
};
/** Return the Rust top-level module under sourceRoot, or undefined for a crate root or an outside file. */
const topLevelModule = (sourceRoot, filePath) => {
    if (!filePath.startsWith(`${sourceRoot}/`))
        return undefined;
    const name = /^([^/.]+)(?:\.rs$|\/)/u.exec(filePath.slice(sourceRoot.length + 1))?.[1];
    return name === "lib" || name === "main" ? undefined : name;
};
exports.topLevelModule = topLevelModule;
const branchOf = (policy, sourceRoot, filePath) => policy.branches === "top-level-module"
    ? topLevelModule(sourceRoot, filePath)
    : immediateChild(sourceRoot, node_path_1.default.posix.dirname(filePath));
const isIndex = (filePath) => /^index\.[cm]?[jt]sx?$/u.test(node_path_1.default.posix.basename(filePath));
const validatePolicy = ({ allowedRuntimeDependencies = [], branches, roleFor, sourceRoots }) => {
    if (branches !== undefined && !branchDerivations.includes(branches))
        throw (0, querying_1.diagnosticError)(`Hierarchy policy has an unknown branch derivation: branches is ${JSON.stringify(branches)}.`, `hierarchyFindings derives branches only as ${branchDerivations.map((name) => `"${name}"`).join(" or ")}.`, "Set branches to one of those, or omit it for directory branches.");
    if (sourceRoots.length === 0 || sourceRoots.some((root) => root.trim().length === 0) || new Set(sourceRoots).size !== sourceRoots.length)
        throw (0, querying_1.diagnosticError)(`Hierarchy policy must declare unique non-empty source roots: sourceRoots is ${JSON.stringify(sourceRoots)}.`, "hierarchyFindings assigns every module to exactly one non-blank source root.", "Remove the blank or duplicated entry from sourceRoots in the component's hierarchy policy.");
    if (allowedRuntimeDependencies.length > 0 && roleFor === undefined)
        throw (0, querying_1.diagnosticError)("Hierarchy runtime dependencies require a role classifier: allowedRuntimeDependencies has entries but no roleFor.", "Allowed dependencies are matched against the roles roleFor assigns to the consumer and the target.", "Add roleFor to the component's hierarchy policy.");
    const sources = allowedRuntimeDependencies.map(({ source }) => source);
    if (new Set(sources).size !== sources.length || allowedRuntimeDependencies.some(({ source, targets }) => source.trim().length === 0 || targets.length === 0 || targets.some((target) => target.trim().length === 0) || new Set(targets).size !== targets.length))
        throw (0, querying_1.diagnosticError)(`Hierarchy runtime dependency roles must be unique and non-empty: allowedRuntimeDependencies is ${JSON.stringify(allowedRuntimeDependencies)}.`, "Each source role is listed once and allows at least one unique, non-blank target role.", "Correct allowedRuntimeDependencies in the component's hierarchy policy.");
};
const roleRelation = (policy, edge, sameRole) => {
    const source = policy.roleFor?.(edge.consumer);
    const target = policy.roleFor?.(edge.target);
    if (source === undefined || target === undefined)
        return false;
    return (sameRole && source === target) || policy.allowedRuntimeDependencies?.some((rule) => rule.source === source && rule.targets.includes(target)) === true;
};
const moduleAccess = (policy, edge) => {
    const source = policy.moduleFor?.(edge.consumer);
    const target = policy.moduleFor?.(edge.target);
    return (source !== undefined && target !== undefined && source.owner === target.owner) ||
        (target?.publicEntry === true && roleRelation(policy, edge, true));
};
const siblingOrParentTarget = (model, edge, policy) => {
    if (moduleAccess(policy, edge))
        return false;
    const sourceDirectory = node_path_1.default.posix.dirname(edge.consumer);
    const targetDirectory = node_path_1.default.posix.dirname(edge.target);
    if (sourceDirectory === targetDirectory || within(sourceDirectory, targetDirectory))
        return false;
    const common = model.graph.commonAncestor(sourceDirectory, targetDirectory);
    if (common === undefined)
        return false;
    const targetChild = immediateChild(common, targetDirectory);
    if (targetChild === undefined)
        return false;
    const boundary = `${common}/${targetChild}`;
    return node_path_1.default.posix.dirname(edge.target) !== boundary || !isIndex(edge.target);
};
const runtimeEdges = (model) => {
    const runtimeFiles = new Set(model.files.production().map(({ filePath }) => filePath));
    return model.moduleEdges.filter(({ consumer, target }) => runtimeFiles.has(consumer) && runtimeFiles.has(target)).toArray();
};
const findingsForEdge = (model, edge, sourceRoot, policy) => {
    const sourceDirectory = node_path_1.default.posix.dirname(edge.consumer);
    const targetDirectory = node_path_1.default.posix.dirname(edge.target);
    if (!within(sourceDirectory, sourceRoot) || !within(targetDirectory, sourceRoot))
        return [];
    const sourceBranch = branchOf(policy, sourceRoot, edge.consumer);
    const targetBranch = branchOf(policy, sourceRoot, edge.target);
    const guidance = policy.crossBranchGuidance;
    const findings = [];
    if (!edge.typeOnly && sourceBranch !== undefined && targetBranch !== undefined && sourceBranch !== targetBranch &&
        !roleRelation(policy, edge, false))
        findings.push((0, core_1.finding)("hierarchy-cross-branch-access", edge.consumer, `${edge.consumer} has a runtime dependency on ${edge.target} across source branches ${sourceBranch} and ${targetBranch}.`, "Independent branches must not depend directly on each other's runtime implementations; that leaks ownership and lifecycle decisions across boundaries." +
            (guidance === undefined ? "" : ` ${guidance.why}`), "First ask whether this dependency belongs here. Remove or rehome it when it does not; otherwise route the relationship through the correct shared owner or invert control with data, a capability, registration, a callback, or an event." +
            (guidance === undefined ? "" : ` ${guidance.how}`), edge.line, edge.column));
    if (policy.branches !== "top-level-module" && siblingOrParentTarget(model, edge, policy))
        findings.push((0, core_1.finding)("hierarchy-child-index-boundary", edge.consumer, `${edge.consumer} reaches child module ${edge.target} directly instead of through its immediate directory index.`, "Parent and sibling modules must depend on a child's public surface; direct implementation paths couple consumers to private layout and bypass the owned boundary.", "First ask whether the dependency belongs here. Remove, rehome, or invert it when it does not; otherwise expose only the intentional contract from the immediate child's index and import that surface.", edge.line, edge.column));
    return findings;
};
/** Build hierarchy findings for production runtime edges, leaving branch and dependency policy to the caller. */
const hierarchyFindings = (policy) => (model) => {
    validatePolicy(policy);
    return runtimeEdges(model).flatMap((edge) => policy.sourceRoots.flatMap((sourceRoot) => findingsForEdge(model, edge, sourceRoot, policy)));
};
exports.hierarchyFindings = hierarchyFindings;
