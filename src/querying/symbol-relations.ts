/** Purpose: Read ordinary relation and literal facts from the same ordered native occurrences. */
import * as ast from "typescript7/ast";
import type { Node, SourceFile } from "typescript7/ast";

import type { SymbolDeclarationRef, SymbolRelationFact } from "./source-tree-facts";
import { externalPaths } from "./symbol-observations";
import { collectIndex } from "./ts7-evidence/declarations";
import { dynamicCalls, originFor } from "./ts7-evidence/origins";
import { querySites } from "./ts7-evidence/semantics";
import { planSites, type Site } from "./ts7-evidence/sites";
import { declarationKind, declarationName, locationOf, memberName, qualifiedNameOf } from "./ts7-ordinary-ast";
import type { QuerySession } from "./ts7-session";
import { callLiteralsOf } from "./ts7-session-expressions";
import { isChecked, selectedSource } from "./ts7-session-syntax";

type Resolved = { readonly target: SymbolDeclarationRef; readonly external?: true };

function references(session: QuerySession, ends: boolean) {
  const externalPath = externalPaths(session);
  const refs = new Map<Node, Resolved | undefined>();
  return (node: Node): Resolved | undefined => {
    if (refs.has(node)) return refs.get(node);
    const member = memberName(node);
    const local = ast.isPropertyAssignment(node) || ast.isParameterDeclaration(node) ||
      ast.isBindingElement(node) || ast.isTypeParameterDeclaration(node) ? node.name?.getText() : undefined;
    const name = member ?? declarationName(node) ?? local;
    if (name === undefined) return undefined;
    const kind = member === undefined ? declarationKind(node) : "member";
    const qualifiedName = qualifiedNameOf(node, name);
    const file = session.positionOf(node).file;
    const external = externalPath(node, file);
    if (external === null) return undefined;
    const target: SymbolDeclarationRef = {
      filePath: external ?? file, name, ...locationOf(node, ends),
      ...(kind === undefined ? {} : { kind }),
      ...(qualifiedName === undefined ? {} : { qualifiedName }),
    };
    const result: Resolved = external ? { target, external: true } : { target };
    refs.set(node, result);
    return result;
  };
}

function syntaxSites(session: QuerySession, file: SourceFile) {
  const path = session.relative(file.fileName);
  if (!path || selectedSource(session, path) !== file) throw new Error("Syntax belongs to a different query session.");
  const nodes: Node[] = [];
  const visit = (node: Node) => {
    nodes.push(node);
    node.forEachChild(visit);
  };
  visit(file);
  return planSites(nodes);
}

export function collectSymbolRelations(
  session: QuerySession, sources: Iterable<SourceFile>, owners: ReadonlyMap<Node, SymbolDeclarationRef>, ends = false,
) {
  const files = [...sources];
  const index = collectIndex(session, files.filter((file) => isChecked(session, file)).map((file) => session.pathOf(file)!));
  const checked = planSites(index.nodes).filter((site) => site.legacy);
  const byFile = new Map<SourceFile, Site[]>(index.sources.map((source) => [source, []]));
  for (const site of checked) byFile.get(site.node.getSourceFile())!.push(site);
  const answers = querySites(session, index, checked);
  const dynamic = dynamicCalls(session, checked);
  const reference = references(session, ends);

  function resolve(site: Site) {
    const origin = originFor(site, answers, index, dynamic.get(site));
    if (!origin.target) return undefined;
    const symbol = answers.targets.get(site);
    const value = answers.value(symbol);
    const fromValue = value && reference(value);
    if (fromValue) return fromValue;
    for (const node of answers.declarations(symbol)) {
      const target = reference(node);
      if (target) return target;
    }
    const signature = origin.selected;
    if (!signature) return undefined;
    return reference(site.operand.kind === ast.SyntaxKind.SuperKeyword &&
      ast.isConstructSignatureDeclaration(signature) && ast.isInterfaceDeclaration(signature.parent)
      ? signature.parent : signature);
  }

  const symbolRelations: SymbolRelationFact[] = [];
  const calls: (ast.CallExpression | ast.NewExpression)[] = [];
  for (const file of files) {
    const typed = byFile.get(file);
    const fileOwner = owners.get(file);
    if (!fileOwner) throw new Error(`Missing symbol relation owner for ${file.fileName}`);
    for (const site of typed ?? syntaxSites(session, file)) {
      const { node, kind } = site;
      if (!site.legacy || kind === "heritage") continue;
      if (ast.isCallOrNewExpression(node)) calls.push(node);
      let scope = node.parent;
      while (scope && !owners.has(scope)) scope = scope.parent;
      const operand = site.operand.getText();
      const target = typed && resolve(site);
      symbolRelations.push({
        source: owners.get(scope) ?? fileOwner, kind, evidence: { filePath: fileOwner.filePath, ...locationOf(node, ends) },
        ...(ends ? { operandText: operand } : {}),
        ...(target ?? { targetText: operand }),
      });
    }
  }
  return { symbolRelations, callLiterals: callLiteralsOf(session, calls, owners, ends, (node) => locationOf(node, ends)) };
}
