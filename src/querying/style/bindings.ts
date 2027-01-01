/** Purpose: Share ownership checks and batched symbol reads across one style walk. */
import * as ast from "typescript7/ast";

import type { QuerySession } from "../ts7-session";
import {
  comesFromPackageExport, declarationsOf, identitiesOf, primeSymbols, projectPath, resolvedSymbol,
  type PackageExportSelector, type SymbolIdentity,
} from "../ts7-symbols";

export const isConst = (node: ast.VariableDeclaration): boolean =>
  ast.isVariableDeclarationList(node.parent) && ast.isVariableStatement(node.parent.parent) &&
  (node.parent.flags & ast.NodeFlags.BlockScoped) === ast.NodeFlags.Const;

export function styleBindings(session: QuerySession, root: string, checked: boolean) {
  const declarations = new Map<ast.Node, ast.Node[]>();
  const identities = new Map<ast.Node, SymbolIdentity[]>();
  const visited = new Set<ast.Node>();
  function prime(nodes: readonly ast.Node[]) {
    if (!checked) return;
    const sites: ast.Node[] = [];
    const shorthands: ast.Node[] = [];
    const visit = (node: ast.Node): void => {
      if (visited.has(node)) return;
      visited.add(node);
      if (ast.isShorthandPropertyAssignment(node)) shorthands.push(node);
      if (ast.isIdentifier(node) || ast.isPropertyAccessExpression(node) || ast.isElementAccessExpression(node))
        sites.push(node);
      node.forEachChild(visit);
    };
    nodes.forEach(visit);
    primeSymbols(session, sites);
    if (shorthands.length) {
      const raw = session.shorthands(shorthands).filter((symbol) => symbol !== undefined);
      const resolved = session.aliases(raw).filter((symbol) => symbol !== undefined);
      session.symbolDeclarations(resolved);
      session.valueDeclarations(resolved);
    }
  }

  return {
    prime,
    path: (source: ast.SourceFile) => projectPath(source, root, session),
    matches: (node: ast.Node, selector: PackageExportSelector) =>
      checked && comesFromPackageExport(session, node, selector),
    declarations(node: ast.Node) {
      if (!checked) return [];
      const cached = declarations.get(node);
      if (cached) return cached;
      const result = declarationsOf(session, node);
      declarations.set(node, result);
      return result;
    },
    identities(node: ast.Node) {
      if (!checked) return [];
      const cached = identities.get(node);
      if (cached) return cached;
      const result = identitiesOf(session, node, root);
      identities.set(node, result);
      return result;
    },
    shorthand(property: ast.ShorthandPropertyAssignment) {
      if (!checked) return property.name;
      const symbol = resolvedSymbol(session, session.shorthands([property])[0]);
      if (!symbol || session.symbolDeclarations([symbol])[0].includes(undefined)) return property.name;
      const declaration = session.valueDeclarations([symbol])[0];
      if (declaration && ast.isVariableDeclaration(declaration))
        return isConst(declaration) ? declaration.initializer ?? property.name : declaration.name;
      if (declaration && (ast.isParameterDeclaration(declaration) || ast.isBindingElement(declaration)))
        return declaration.name ?? property.name;
      return property.name;
    },
  };
}

export type StyleBindings = ReturnType<typeof styleBindings>;
