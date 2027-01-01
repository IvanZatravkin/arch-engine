/** Purpose: Resolve module exports once, retaining both the exported spelling and the declaration occurrence. */
import * as astNs from "typescript7/ast";
import type { BindingName, Node, SourceFile } from "typescript7/ast";
import type { QuerySession } from "../ts7-session";
import { isChecked } from "../ts7-session-syntax";
import type { DeclarationEvidence, DeclRef, TypeScriptEvidence } from "../typescript-evidence";
import type { Fingerprint } from "./content";
import type { Rendered } from "./declared";
import { isCallable, isTypeOnly, ownerOf, type Index } from "./declarations";
import type { Answers } from "./semantics";
import { renderSignatures } from "./signatures";

const {
  SyntaxKind, isBinaryExpression, isBindingElement, isClassDeclaration,
  isExportAssignment, isExportDeclaration, isExpressionStatement, isFunctionDeclaration,
  isIdentifier, isImportDeclaration, isImportEqualsDeclaration, isInterfaceDeclaration,
  isNamedExports, isNamespaceExport, isObjectLiteralExpression, isPropertyAccessExpression,
  isPropertyAssignment, isSourceFile, isSpreadAssignment, isStringLiteral,
  isTypeAliasDeclaration, isVariableStatement,
} = astNs;
const { EqualsToken } = SyntaxKind;

interface ExportSite {
  readonly node: Node;
  readonly typeOnly: boolean;
}

export interface Entry extends ExportSite {
  readonly name: string;
  readonly declaration?: Node;
  readonly moduleNamespace?: boolean;
  readonly incomplete?: boolean;
}

function exportSites(session: QuerySession, source: SourceFile, answers: Answers) {
  const explicit = new Map<string, ExportSite>();
  const stars = new Map<string, ExportSite>();
  for (const node of source.statements) {
    if (isExportAssignment(node)) {
      explicit.set(node.isExportEquals ? "export=" : "default", { node, typeOnly: false });
    }
    if (!isExportDeclaration(node)) continue;
    const clause = node.exportClause;
    if (clause && isNamedExports(clause)) {
      for (const item of clause.elements) {
        explicit.set(item.name.text, { node: item, typeOnly: node.isTypeOnly || item.isTypeOnly });
      }
    } else if (clause && isNamespaceExport(clause)) {
      explicit.set(clause.name.text, { node: clause, typeOnly: node.isTypeOnly });
    } else if (node.moduleSpecifier && isChecked(session, source)) {
      const path = session.resolutionOf(node.moduleSpecifier).file;
      const imported = path && session.sourceFor(path);
      if (!imported) continue;
      for (const { name } of answers.exports.get(imported) ?? []) {
        if (name === "default" || stars.get(name)?.typeOnly === false) continue;
        stars.set(name, { node, typeOnly: node.isTypeOnly });
      }
    }
  }
  return { explicit, stars };
}

// In CommonJS, the checker can expose only the export assignment itself. Preserve
// explicit written names, without inferring a declaration or a callable signature.
function commonJsSites(source: SourceFile, detached: Set<string>): Map<string, ExportSite> {
  const names = new Map<string, ExportSite>();
  if (!/\.[cm]?jsx?$/iu.test(source.fileName)) return names;
  const isWrapper = (name: BindingName): boolean => isIdentifier(name)
    ? name.text === "module" || name.text === "exports"
    : name.elements.some((item) => isBindingElement(item) && !!item.name && isWrapper(item.name));
  for (const statement of source.statements) {
    if (isImportDeclaration(statement) || isImportEqualsDeclaration(statement) ||
      (isVariableStatement(statement) && statement.declarationList.declarations.some(({ name }) =>
        isWrapper(name))) ||
      ((isFunctionDeclaration(statement) || isClassDeclaration(statement)) &&
        statement.name && isWrapper(statement.name))) return names;
  }
  const moduleExports = (node: Node) => isPropertyAccessExpression(node) && isIdentifier(node.expression) &&
    node.expression.text === "module" && node.name.getText() === "exports";
  let attached = true;
  for (const statement of source.statements) {
    if (!isExpressionStatement(statement) || !isBinaryExpression(statement.expression)) continue;
    const { left, right, operatorToken } = statement.expression;
    if (operatorToken.kind !== EqualsToken) continue;
    if (isIdentifier(left) && left.text === "module") break;
    if (isIdentifier(left) && left.text === "exports") attached = false;
    if (moduleExports(left)) {
      for (const name of names.keys()) detached.add(name);
      names.clear();
      attached = false;
      if (!isObjectLiteralExpression(right)) continue;
      for (const property of right.properties) {
        if (isSpreadAssignment(property)) continue;
        const { name } = property;
        if (!isIdentifier(name) && !isStringLiteral(name)) continue;
        if (name.text === "__proto__" && isPropertyAssignment(property)) continue;
        names.set(name.text, { node: property, typeOnly: false });
      }
    } else if (isPropertyAccessExpression(left)) {
      const name = left.name.getText();
      const viaExports = isIdentifier(left.expression) && left.expression.text === "exports";
      if (viaExports && !attached) detached.add(name);
      else if (viaExports || moduleExports(left.expression)) names.set(name, { node: left, typeOnly: false });
    }
  }
  return names;
}

export function exportsOf(session: QuerySession, source: SourceFile, answers: Answers): Entry[] {
  const { explicit, stars } = exportSites(session, source, answers);
  const rows: Entry[] = [];
  const detached = new Set<string>();
  const written = commonJsSites(source, detached);
  for (const symbol of answers.exports.get(source) ?? []) {
    const { name } = symbol;
    if (detached.has(name) && !written.has(name) && !explicit.has(name) && !stars.has(name)) continue;
    const rawDeclarations = answers.declarations(symbol);
    const raw = rawDeclarations.find((node) => node.getSourceFile() === source);
    const site = explicit.get(name) ?? written.get(name) ?? (raw ? { node: raw, typeOnly: false } : stars.get(name));
    const resolved = answers.aliases.get(symbol);
    const declarations = answers.declarations(resolved);
    const incomplete = rawDeclarations.length !== symbol.declarations.length ||
      Boolean(symbol.valueDeclaration && !answers.value(symbol)) ||
      Boolean(resolved && (declarations.length !== resolved.declarations.length ||
        (resolved.valueDeclaration && !answers.value(resolved))));
    const targets = incomplete ? [] : declarations.filter((node) => !isSourceFile(node));
    written.delete(name);
    if (targets.length === 0) {
      // A module namespace resolves to a source file. Its text is not a signature.
      rows.push({
        name, node: site?.node ?? source, typeOnly: site?.typeOnly ?? false,
        incomplete, moduleNamespace: !incomplete && declarations.length > 0,
      });
    }
    for (const declaration of targets) {
      rows.push({
        name, declaration, node: site?.node ?? source,
        typeOnly: Boolean(site?.typeOnly || isTypeAliasDeclaration(declaration) || isInterfaceDeclaration(declaration)),
      });
    }
    explicit.delete(name);
  }
  // Even an unresolved export can explain a missing public surface.
  for (const [name, site] of explicit) rows.push({ name, ...site });
  for (const [name, site] of written) if (!explicit.has(name)) rows.push({ name, ...site });
  return rows;
}

function declarationRows(
  session: QuerySession, index: Index, components: ReadonlySet<Node>,
  rendered: ReadonlyMap<Node, Rendered>, fingerprint: Fingerprint,
): DeclarationEvidence[] {
  const key = ({ file, kind, qualifiedName }: DeclRef) => `${file}\0${kind}\0${qualifiedName}`;
  const overloads = new Set<string>();
  for (const node of components) {
    const ref = index.declarations.get(node);
    if (ref && isCallable(node)) overloads.add(key(ref));
  }
  return [...index.declarations].map(([node, ref]) => {
    const owner = ownerOf(index, node);
    const typeOnly = isTypeOnly(node);
    const callable = !typeOnly && isCallable(node);
    const component = !typeOnly && (components.has(node) || (callable && overloads.has(key(ref))));
    const { signature, evidence } = rendered.get(node)!;
    return {
      ref, location: session.positionOf(node), ...(owner ? { owner } : {}),
      ...(component ? { component: true as const } : {}), ...(callable ? { callable: true as const } : {}),
      ...(typeOnly ? { typeOnly: true as const } : {}),
      signature, signatureEvidence: [evidence], fingerprint: fingerprint(node),
    };
  });
}

export function collectDeclarations(
  session: QuerySession, index: Index, answers: Answers, components: ReadonlySet<Node>, fingerprint: Fingerprint,
  render: typeof renderSignatures = renderSignatures,
): Pick<TypeScriptEvidence, "declarations" | "modules"> {
  const entries = index.sources.map((source) => exportsOf(session, source, answers));
  const targets = entries.flatMap((rows) => rows.flatMap(({ declaration }) => declaration ?? []));
  const rendered = render(session, [...index.declarations.keys(), ...targets]);
  return {
    declarations: declarationRows(session, index, components, rendered, fingerprint),
    modules: index.sources.map((source, i) => ({
      file: session.pathOf(source)!,
      lines: source.getLineAndCharacterOfPosition(source.text.length).line + 1,
      semanticFingerprint: fingerprint(source),
      exports: entries[i]!.map(({ name, node, typeOnly, declaration, moduleNamespace, incomplete }) => {
        const location = session.positionOf(node);
        const target = index.declarationAt(declaration);
        const result = declaration && rendered.get(declaration);
        return {
          name, typeOnly, location, ...(target ? { target } : {}),
          signature: result?.evidence.status === "available" ? result.signature : null,
          signatureEvidence: result?.evidence ?? {
            location, basis: "compiler" as const, status: "unavailable" as const,
            detail: incomplete ? "A declaration for this export is unavailable." :
              moduleNamespace ? "The module namespace has no single declaration signature." :
              "The checker could not resolve a declaration for this export.",
          },
        };
      }),
    })),
  };
}
