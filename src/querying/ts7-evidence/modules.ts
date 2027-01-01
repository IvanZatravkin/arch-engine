/** Purpose: Project the program's final import decisions into module sites and consumer facts. */
import { isBuiltin } from "node:module";
import * as astNs from "typescript7/ast";
import type { Node } from "typescript7/ast";
import { manifestParseError } from "../diagnostic";
import type { QueryContext } from "../index";
import type { ModuleObservationCollection } from "../module-observations";
import { declaredPackageNames, packageNameOf, resolutionFailure } from "../module-specifiers";
import type { ConsumerEdgeFact, SourceTreeFacts, UnresolvedImportFact } from "../source-tree-facts";
import { legacyPosition } from "../legacy-position";
import { loaderBindings } from "../require-binding";
import { resolutionFor } from "../ts7-resolution-plan";
import { syntaxPosition } from "../ts7-session-syntax";
import { hostForSession, type QuerySession } from "../ts7-session";
import type { ModuleObservation } from "../typescript-evidence";
import { workspaceMembership } from "../workspace-membership";
import type { Fingerprint } from "./content";
import { ownerOf, type Index } from "./declarations";
import type { Answers } from "./semantics";

const {
  SyntaxKind, isCallExpression, isExportDeclaration, isExternalModuleReference, isIdentifier,
  isImportDeclaration, isImportEqualsDeclaration, isImportTypeNode, isLiteralTypeNode,
  isNamedExports, isNamedImports, isStringLiteralLikeNode,
} = astNs;
const { ImportKeyword, TypeKeyword } = SyntaxKind;

interface Site {
  readonly kind: ConsumerEdgeFact["kind"];
  readonly node: Node;
  readonly argument: Node | undefined;
  readonly typeOnly: boolean;
}

export { importLiteral } from "../require-binding";

function sitesFor(
  session: QuerySession, context: QueryContext, nodes: readonly Node[], shadowedRequires: Set<string>,
): Site[] {
  const sites: Site[] = [];
  const shadowed = context.collectCommonJs === false ? undefined : loaderBindings(session, nodes);
  for (const node of nodes) {
    if (isImportDeclaration(node)) {
      const clause = node.importClause;
      const named = clause?.namedBindings;
      const typeOnly = clause?.phaseModifier === TypeKeyword || Boolean(clause && !clause.name &&
        named && isNamedImports(named) && named.elements.length && named.elements.every((item) => item.isTypeOnly));
      sites.push({ kind: "import", node, argument: node.moduleSpecifier, typeOnly });
    } else if (isExportDeclaration(node) && node.moduleSpecifier) {
      const named = node.exportClause;
      const typeOnly = node.isTypeOnly || Boolean(named && isNamedExports(named) &&
        named.elements.length && named.elements.every((item) => item.isTypeOnly));
      sites.push({ kind: "re-export", node, argument: node.moduleSpecifier, typeOnly });
    } else if (isCallExpression(node)) {
      const operand = node.expression;
      if (operand.kind === ImportKeyword) {
        sites.push({ kind: "dynamic-import", node, argument: node.arguments[0], typeOnly: false });
      } else if (context.collectCommonJs !== false && isIdentifier(operand) && operand.text === "require") {
        if (shadowed?.has(operand)) {
          const file = context.files.relative(node.getSourceFile().fileName);
          shadowedRequires.add(`${file}\0${node.getStart()}`);
        } else sites.push({ kind: "require", node, argument: node.arguments[0], typeOnly: false });
      }
    } else if (context.collectCommonJs !== false && isImportEqualsDeclaration(node) &&
      isExternalModuleReference(node.moduleReference)) {
      sites.push({ kind: "require", node, argument: node.moduleReference.expression, typeOnly: node.isTypeOnly });
    } else if (context.includeTypeImportEdges && isImportTypeNode(node)) {
      const argument = isLiteralTypeNode(node.argument) ? node.argument.literal : node.argument;
      sites.push({ kind: "type-import", node, argument, typeOnly: true });
    }
  }
  return sites;
}

export function collectModules(
  session: QuerySession, context: QueryContext, index: Index, _answers: Answers, fingerprint: Fingerprint,
): ModuleObservationCollection {
  return projectModules(session, context, index, { index, fingerprint });
}

export function projectModules(
  session: QuerySession, context: QueryContext, syntax: Pick<Index, "sources" | "nodes">,
  review?: { readonly index: Index; readonly fingerprint: Fingerprint },
): ModuleObservationCollection {
  const host = hostForSession(session);
  if (context.files !== host.files) throw new Error("Module collection requires the session's snapshot.");
  const inputErrors: { detail: string; filePath: string }[] = [];
  let packages: ReadonlySet<string>;
  try {
    packages = declaredPackageNames(context.files);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    if (context.strict) throw manifestParseError("package.json", error.message);
    inputErrors.push({ detail: error.message, filePath: "package.json" });
    packages = new Set();
  }
  for (const { detail, filePath } of workspaceMembership(context.files).inputErrors) {
    if (!inputErrors.some((entry) => entry.filePath === filePath && entry.detail === detail)) inputErrors.push({ detail, filePath });
  }
  const files = new Map(syntax.sources.map((source, i) => [session.relative(source.fileName)!, i]));
  const observations: ModuleObservation[] = [];
  const consumers: ConsumerEdgeFact[] = [];
  const externalImports: NonNullable<SourceTreeFacts["externalImports"]>[number][] = [];
  const unresolvedImports: UnresolvedImportFact[] = [];
  const shadowedRequires = new Set<string>();
  const sites = sitesFor(session, context, syntax.nodes, shadowedRequires);
  const kinds = ["import", "re-export", "dynamic-import", "require", "type-import", "resource"];
  if (!review) {
    // Ordinary facts use the historical syntax-category order, with import-equals after require calls.
    const order = new Map(syntax.sources.map((source, index) => [source, index]));
    const categories = ["import", "re-export", "dynamic-import", "require", "import-equals", "type-import"];
    const rank = (site: Site) => categories.indexOf(isImportEqualsDeclaration(site.node) ? "import-equals" : site.kind);
    sites.sort((a, b) => order.get(a.node.getSourceFile())! - order.get(b.node.getSourceFile())! || rank(a) - rank(b));
  }
  for (const { node, argument, kind, typeOnly } of sites) {
    const span = syntaxPosition(session, node);
    const { file: consumer, endLine, endColumn } = span;
    const { line, column } = review ? span : legacyPosition(node);
    const usage = argument && isStringLiteralLikeNode(argument) ? argument : undefined;
    const literal = usage?.text;
    const specifier = literal ?? argument?.getText();
    const target = usage ? resolutionFor(host, usage) :
      { state: "dynamic" as const, reason: "non-literal module specifier" };
    if (review) {
      const owner = ownerOf(review.index, node, "module");
      observations.push({
        kind: typeOnly ? "type-import" : kind === "re-export" ? "reexport" : "import",
        span, ...(owner ? { owner } : {}), ...(specifier !== undefined ? { specifier } : {}),
        text: node.getText(), fingerprint: review.fingerprint(node), target,
      });
    }
    if (target.state === "local-missing" || target.state === "dynamic" || target.state === "uncaptured") {
      if (context.strict && target.state !== "uncaptured") resolutionFailure(consumer, literal);
      unresolvedImports.push({
        filePath: consumer, kind, line, typeOnly, specifier: specifier ?? "",
        ...(target.state === "uncaptured" && target.file ? { targetFile: target.file } : {}),
      });
      continue;
    }
    if (literal === undefined) continue;
    // Ordinary and review facts have distinct serialized field orders.
    const end = context.includeEndPositions ? { endLine, endColumn } : {};
    if (target.state === "external" || target.state === "unclassified") {
      const packageName = packageNameOf(literal);
      const unresolved = !isBuiltin(literal) && (!packages.has(packageName) ||
        (!target.file && context.files.provenance.dependencyTypes === "installed"));
      const missing = unresolved ? { unresolved: true as const } : {};
      externalImports.push(review
        ? { consumer, kind, line, column, typeOnly, specifier: literal, ...end, packageName, ...missing }
        : { ...missing, consumer, kind, line, column, packageName, specifier: literal, typeOnly, ...end });
      continue;
    }
    if (!target.file) continue;
    const outOfScope = !files.has(target.file);
    const resource = !/\.[cm]?[jt]sx?$/iu.test(target.file);
    if (outOfScope && !(resource ? context.includeResourceEdges : context.includeOutOfScopeEdges)) continue;
    const edgeKind = resource && context.includeResourceEdges ? "resource" : kind;
    const boundary = outOfScope ? { outOfScope: true as const } : {};
    consumers.push(review
      ? { consumer, kind: edgeKind, line, column, typeOnly, specifier: literal, ...end, target: target.file, ...boundary }
      : { consumer, kind: edgeKind, target: target.file, specifier: literal, typeOnly, line, column, ...end, ...boundary });
  }
  if (review) consumers.sort((a, b) => files.get(a.consumer)! - files.get(b.consumer)! || kinds.indexOf(a.kind) - kinds.indexOf(b.kind));
  return { observations, consumers, externalImports, unresolvedImports, inputErrors, shadowedRequires };
}
