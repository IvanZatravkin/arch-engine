/** Purpose: Project source-tree relations from review's declaration and invocation answers. */
import * as astNs from "typescript7/ast";
import type { Node } from "typescript7/ast";
import type { QueryContext } from "../index";
import type { SymbolDeclarationRef, SymbolRelationFact } from "../source-tree-facts";
import { externalPaths } from "../symbol-observations";
import type { QuerySession } from "../ts7-session";
import type { Span } from "../typescript-evidence";
import { declarationKind, nameOf, qualifiedName, selected, topLevel, type Index } from "./declarations";
import type { Site } from "./sites";

const {
  SyntaxKind, isBindingElement, isConstructSignatureDeclaration, isEnumMember,
  isIdentifier, isInterfaceDeclaration, isParameterDeclaration, isPropertyAssignment,
  isSourceFile, isTypeParameterDeclaration, isVariableDeclaration,
} = astNs;
const { SuperKeyword } = SyntaxKind;

export function legacyRelations(session: QuerySession, index: Index, context: QueryContext) {
  const externalPath = externalPaths(session);
  const ends = context.includeEndPositions;
  const owners = new Map<Node, true>();
  for (const node of index.declarations.keys()) {
    if (selected(node, context.includeNestedDeclarations, context.includeSymbolRelations, owners)) owners.set(node, true);
  }
  const refs = new Map<Node, { target: SymbolDeclarationRef; external?: true }>();
  const position = ({ file, line, column, endLine, endColumn }: Span) =>
    ({ filePath: file, line, column, ...(ends ? { endLine, endColumn } : {}) });
  const reference = (node: Node) => {
    if (refs.has(node)) return refs.get(node);
    const ref = index.declarations.get(node);
    const kind = ref?.kind ?? declarationKind(node);
    const legacyKind = kind === "constructor" || kind === "method" || kind === "property" || isEnumMember(node)
      ? "member" : kind;
    if (!legacyKind && !isBindingElement(node) && !isParameterDeclaration(node) &&
      !isTypeParameterDeclaration(node) && !isPropertyAssignment(node)) return undefined;
    const name = ref?.name ?? nameOf(node) ?? "default";
    const qualified = ref?.qualifiedName ?? qualifiedName(node, name);
    const span = session.positionOf(node);
    const external = externalPath(node, span.file);
    if (external === null) return undefined;
    const target: SymbolDeclarationRef = {
      ...position(span), filePath: external ?? span.file, name,
      ...(legacyKind ? { kind: legacyKind } : {}),
      ...(qualified !== name ? { qualifiedName: qualified } : {}),
    };
    const result = { target, ...(external ? { external: true as const } : {}) };
    refs.set(node, result);
    return result;
  };
  const source = (node: Node, filePath: string): SymbolDeclarationRef => {
    for (let current = node.parent; current && !isSourceFile(current); current = current.parent) {
      if (isVariableDeclaration(current) && !isIdentifier(current.name) && topLevel(current)) {
        return { ...position(session.positionOf(current)), kind: "variable", name: current.name.getText() };
      }
      if (!owners.has(current) && !(isEnumMember(current) && owners.has(current.parent))) continue;
      const owner = reference(current);
      if (owner) return owner.target;
    }
    return { filePath, name: "<module>", kind: "module", line: 1, column: 1 };
  };
  const relations: SymbolRelationFact[] = [];
  return {
    relations,
    add(site: Site, span: Span, target: Node | undefined) {
      if (!site.legacy || site.kind === "heritage") return;
      const operand = site.operand.getText();
      const declaration = target && site.operand.kind === SuperKeyword &&
        isConstructSignatureDeclaration(target) && isInterfaceDeclaration(target.parent)
        ? target.parent : target;
      const ref = declaration ? reference(declaration) : undefined;
      relations.push({
        source: source(site.node, span.file), kind: site.kind, evidence: position(span),
        ...(ends ? { operandText: operand } : {}),
        ...(ref ?? { targetText: operand }),
      });
    },
  };
}
