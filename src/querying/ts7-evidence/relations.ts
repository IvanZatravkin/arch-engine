/** Purpose: Project the same checked origins to review evidence, source relations and dynamic boundaries. */
import { isBuiltin } from "node:module";
import * as astNs from "typescript7/ast";
import type { Node, SourceFile } from "typescript7/ast";
import type { QueryContext } from "../index";
import type { ModuleObservationCollection } from "../module-observations";
import { installedPath } from "../symbol-observations";
import { packageNameOf } from "../ts7-resolution-targets";
import type { QuerySession } from "../ts7-session";
import type { Span, SymbolObservation, TypeScriptEvidence } from "../typescript-evidence";
import type { Fingerprint } from "./content";
import { ownerOf, type Index } from "./declarations";
import { legacyRelations } from "./legacy-relations";
import { importLiteral } from "./modules";
import { dynamicCalls, originFor } from "./origins";
import type { Answers } from "./semantics";
import { accessRoot, type Site } from "./sites";

const {
  SyntaxKind, isBindingElement, isCallOrNewExpression, isIdentifier, isMetaProperty,
  isNewExpression, isPropertyAccessExpression, isShorthandPropertyAssignment, isStringLiteralLikeNode,
} = astNs;
const { ImportKeyword } = SyntaxKind;

function literalFor(answers: Answers, operand: Node) {
  for (const declaration of answers.declarations(answers.symbols.get(operand))) {
    const literal = importLiteral(declaration);
    if (literal) return literal;
  }
  return undefined;
}

function packageOf(session: QuerySession, answers: Answers, operand: Node, target?: Node): string | undefined {
  if (target) {
    const source = target.getSourceFile();
    if (session.isLibrary(source)) return undefined;
    const installed = installedPath(session, source);
    return installed ? packageNameOf(installed) : undefined;
  }
  const specifier = literalFor(answers, operand)?.text;
  return specifier && !/^[./#]/u.test(specifier) && !isBuiltin(specifier) ? packageNameOf(specifier) : undefined;
}

function routeFor(
  session: QuerySession, answers: Answers, sources: ReadonlySet<SourceFile>, operand: Node, target?: Node,
): SymbolObservation["route"] {
  if (!target || !sources.has(target.getSourceFile())) return undefined;
  const implementationFile = session.pathOf(target.getSourceFile())!;
  if (operand.getSourceFile() === target.getSourceFile()) return { specifier: "", implementationFile, via: "local" };
  const literal = literalFor(answers, accessRoot(operand));
  if (!literal) return { specifier: "", implementationFile, via: "unknown" };
  const entryFile = session.resolutionOf(literal).file;
  return {
    specifier: literal.text, ...(entryFile ? { entryFile } : {}), implementationFile,
    via: !entryFile ? "unknown" : entryFile === implementationFile ? "direct" : "reexport",
  };
}

function workerEntry(node: Node, answers: Answers, sources: ReadonlySet<SourceFile>) {
  if (!isNewExpression(node) || !isIdentifier(node.expression)) return null;
  const url = node.arguments?.[0];
  if (!url || !isNewExpression(url) || !isIdentifier(url.expression) ||
    url.expression.text !== "URL" || url.arguments?.length !== 2) return null;
  const captured = (identifier: Node) => answers.declarations(answers.symbols.get(identifier))
    .some((declaration) => sources.has(declaration.getSourceFile()));
  if (captured(node.expression) || captured(url.expression)) return null;
  const [literal, base] = url.arguments;
  if (!literal || !isStringLiteralLikeNode(literal) || !base || !isPropertyAccessExpression(base) ||
    base.name.getText() !== "url" || !isMetaProperty(base.expression) ||
    base.expression.keywordToken !== ImportKeyword) return null;
  return /^\.{1,2}\/[^\\?#]+$/u.test(literal.text) ? { specifier: literal.text } : null;
}

const boundary = /(?:\.|^)(?:postMessage|addEventListener|emit|dispatch|subscribe|autorun|reaction|observe|Worker|SharedWorker)$/u;
const key = ({ file, start }: Span) => `${file}\0${start}`;

export function collectRelations(
  session: QuerySession, index: Index, sites: readonly Site[], answers: Answers,
  modules: ModuleObservationCollection, fingerprint: Fingerprint, context: QueryContext,
) {
  const sources = new Set(index.sources);
  const components = new Set(index.jsxOwners);
  const moduleKeys = new Set(modules.observations.map(({ span }) => key(span)));
  const dynamic = dynamicCalls(session, sites);
  const legacy = legacyRelations(session, index, context);
  const symbolSites: SymbolObservation[] = [];
  const dynamicBoundaries: TypeScriptEvidence["dynamicBoundaries"][number][] = [];
  for (const site of sites) {
    const { node, kind } = site;
    const span = session.positionOf(node);
    const origin = originFor(site, answers, index, dynamic.get(site));
    legacy.add(site, span, origin.target);
    // A call consumes its access chain, but each ambiguous prefix is a separate unresolved reference.
    if (!site.review && (!origin.reason || origin.target)) continue;
    if (isCallOrNewExpression(node)) {
      const label = node.expression.getText();
      if (boundary.test(label)) {
        const worker = label === "Worker" || label === "SharedWorker";
        const owner = ownerOf(index, node);
        dynamicBoundaries.push({
          span, label, ...(owner ? { owner } : {}),
          ...(worker ? { workerEntry: workerEntry(node, answers, sources) } : {}),
        });
      }
    }
    const operand = site.operand.getText();
    const requireCall = kind === "call" && operand === "require";
    if (requireCall && moduleKeys.has(key(span))) continue;
    const owner = ownerOf(index, node, "symbol");
    const target = index.declarationAt(origin.target);
    if (kind === "jsx" && origin.target && target) components.add(origin.target);
    const externalPackage = packageOf(session, answers, site.operand, origin.target);
    // An untyped destructure or shorthand still declares a local binding or property.
    // This proves the route to the declaration only, never the identity of its value.
    const local = !origin.reason && !externalPackage && (isShorthandPropertyAssignment(node) ||
      (isBindingElement(node) && node.name === site.operand));
    const route = routeFor(session, answers, sources, site.operand, origin.target ?? (local ? node : undefined));
    symbolSites.push({
      span, kind, operand, text: node.getText(), fingerprint: fingerprint(node),
      ...(owner ? { owner } : {}), ...(target ? { target } : {}),
      ...(origin.selected ? { selectedSignature: session.positionOf(origin.selected) } : {}),
      ...(origin.candidates ? { candidates: origin.candidates.map(session.positionOf) } : {}),
      ...(origin.reason ? { reason: origin.reason } : {}),
      ...(requireCall && modules.shadowedRequires.has(key(span)) ? { requireIsShadowed: true } : {}),
      ...(externalPackage ? { externalPackage } : {}), ...(route ? { route } : {}),
    });
  }
  return { symbolSites, dynamicBoundaries, components, symbolRelations: legacy.relations, dynamic };
}
