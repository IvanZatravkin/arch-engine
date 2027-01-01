/** Purpose: Resolve authored exports and preserve their declaration provenance. */
import * as ts from "typescript7/ast";
import type { Node, SourceFile } from "typescript7/ast";
import type { QueryContext } from "../index";
import { nameOf } from "../ts7-evidence/declarations";
import { endOf } from "../ts7-ordinary-ast";
import { legacyPosition } from "../legacy-position";
import type { PackageBindings } from "./bindings";
import type { PackageAliasFact, PackageDeclarationFact, PackageEntryFact } from "./types";

const positionOf = (node: Node) => {
  const { character, line } = node.getSourceFile().getLineAndCharacterOfPosition(node.getStart());
  return { column: character + 1, line: line + 1, ...endOf(node) };
};

const exportAliasLocations = (source: SourceFile, declaration: Node, name: string, subpath: string, module: string,
  bindings: PackageBindings): PackageAliasFact[] => {
  const locations: PackageAliasFact[] = [];
  for (const statement of source.statements) {
    if (!ts.isExportDeclaration(statement) || !statement.exportClause || !ts.isNamedExports(statement.exportClause)) continue;
    for (const specifier of statement.exportClause.elements) {
      if (specifier.name.text === name) locations.push({
        filePath: bindings.file(source), module, name, subpath, ...positionOf(specifier),
      });
    }
  }
  if (locations.length === 0) locations.push({
    filePath: bindings.file(declaration.getSourceFile()), module, name, subpath, ...positionOf(declaration),
  });
  return locations;
};

const hasJsDoc = (node: Node): boolean => ts.getJSDocCommentsAndTags(node).some((doc) =>
  (ts.getTextOfJSDocComment(doc.comment)?.trim().length ?? 0) > 0 || (ts.isJSDoc(doc) && (doc.tags?.length ?? 0) > 0));

const declarationKindOf = (node: Node): PackageDeclarationFact["kind"] => {
  if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) return "class";
  if (ts.isEnumDeclaration(node)) return "enum";
  if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)) return "function";
  if (ts.isInterfaceDeclaration(node)) return "interface";
  if (ts.isModuleDeclaration(node)) return "namespace";
  if (ts.isTypeAliasDeclaration(node)) return "type";
  if (ts.isVariableDeclaration(node) || ts.isExportAssignment(node)) return "variable";
  return "member";
};

const publicMember = (node: Node): boolean => {
  if (ts.isConstructorDeclaration(node)) return false;
  const modifiers = node.getModifiers() ?? [];
  return !modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.PrivateKeyword || modifier.kind === ts.SyntaxKind.ProtectedKeyword) &&
    !nameOf(node)?.startsWith("#");
};

const isSurfaceMember = (node: Node): boolean => ts.isMethodDeclaration(node) || ts.isMethodSignatureDeclaration(node) ||
  ts.isPropertyDeclaration(node) || ts.isPropertySignatureDeclaration(node) || ts.isGetAccessorDeclaration(node) ||
  ts.isSetAccessorDeclaration(node) || ts.isEnumMember(node) || ts.isParameterDeclaration(node);

const memberNodesOf = (node: Node): Node[] => {
  if (ts.isClassLikeDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isEnumDeclaration(node)) {
    const members: Node[] = [];
    const parameters: Node[] = [];
    for (const member of node.members) {
      if (isSurfaceMember(member) && publicMember(member)) members.push(member);
      if (ts.isConstructorDeclaration(member)) for (const parameter of member.parameters) {
        if (publicMember(parameter) && parameter.getModifiers()?.some(({ kind }) =>
          kind === ts.SyntaxKind.PublicKeyword || kind === ts.SyntaxKind.ReadonlyKeyword)) parameters.push(parameter);
      }
    }
    return [...members, ...parameters];
  }
  return [];
};

export const collectPackageDeclarations = (
  entries: readonly PackageEntryFact[], context: QueryContext, bindings: PackageBindings,
  ambiguousExports: readonly { readonly filePath: string; readonly name: string }[],
): PackageDeclarationFact[] => {
  // Match the base projection when joining declarations. Alias spans always refer to the written token.
  const location = context.typescript?.tree.typescriptEvidence ? positionOf
    : (node: Node) => ({ ...legacyPosition(node), ...endOf(node) });
  const ambiguous = new Set(ambiguousExports.map(({ filePath, name }) => `${filePath}\u0000${name}`));
  const moduleKinds = new Map(context.sourceModules.map(({ filePath, kind }) => [filePath.replaceAll("\\", "/"), kind]));
  const groups = new Map<string, {
    aliases: PackageAliasFact[];
    kind: PackageDeclarationFact["kind"];
    name: string;
    nodes: Node[];
    parentKind?: Exclude<PackageDeclarationFact["kind"], "member">;
    parentName?: string;
    qualifiedName: string;
    static: boolean;
  }>();
  const add = (
    node: Node,
    alias: PackageAliasFact,
    parent?: { readonly kind: Exclude<PackageDeclarationFact["kind"], "member">; readonly name: string },
  ): void => {
    const name = nameOf(node) ?? alias.name;
    const kind = parent === undefined ? declarationKindOf(node) : "member";
    const qualifiedName = parent === undefined ? name : `${parent.name}.${name}`;
    const filePath = bindings.file(node.getSourceFile());
    const isStatic = node.getModifiers()?.some(({ kind }) => kind === ts.SyntaxKind.StaticKeyword) ?? false;
    const key = parent === undefined
      ? `${filePath}:${ts.isFunctionDeclaration(node) ? `${kind}:${name}` : node.getStart()}`
      : `${filePath}:${parent.kind}:${parent.name}:${qualifiedName}:${isStatic}`;
    const group = groups.get(key) ?? {
      aliases: [], kind, name, nodes: [], ...(parent === undefined ? {} : { parentKind: parent.kind, parentName: parent.name }),
      qualifiedName, static: isStatic,
    };
    if (!group.aliases.some((item) => item.filePath === alias.filePath && item.module === alias.module &&
      item.name === alias.name && item.subpath === alias.subpath && item.line === alias.line && item.column === alias.column)) group.aliases.push(alias);
    if (!group.nodes.includes(node)) group.nodes.push(node);
    groups.set(key, group);
    if (parent === undefined && name !== undefined &&
      (kind === "class" || kind === "interface" || kind === "enum"))
      for (const member of memberNodesOf(node)) {
        const memberName = nameOf(member) ?? ts.formatSyntaxKind(member.kind);
        add(member, { ...alias, name: `${alias.name}.${memberName}` }, { kind, name });
      }
  };
  const visit = (source: SourceFile, subpath: string, prefix: string, entryModule: string, ancestors: ReadonlySet<SourceFile>): void => {
    if (ancestors.has(source)) return;
    const filePath = bindings.file(source);
    for (const [name, nodes] of bindings.declarations(source)) for (const node of nodes) {
      if (ambiguous.has(`${filePath}\u0000${name}`)) continue;
      if (ts.isSourceFile(node) && !bindings.external(node)) {
        visit(node, subpath, `${prefix}${name}.`, entryModule, new Set([...ancestors, source]));
        continue;
      }
      for (const alias of exportAliasLocations(source, node, name, subpath, entryModule, bindings)) {
        add(node, { ...alias, name: `${prefix}${alias.name}` });
      }
    }
  };
  for (const entry of entries) {
    if (entry.state !== "resolved" || entry.module === undefined) continue;
    const source = bindings.session.sourceFor(entry.module);
    if (source !== undefined) visit(source, entry.subpath, "", entry.module, new Set());
  }
  return [...groups].map(([, { aliases, kind, name, nodes, parentKind, parentName, qualifiedName, static: isStatic }]) => {
    const node = nodes[0]!;
    const source = node.getSourceFile();
    const filePath = bindings.file(source);
    return {
      aliases,
      ...location(node),
      documented: (() => {
        const visible = nodes.filter((item) =>
          (ts.isMethodDeclaration(item) || ts.isFunctionDeclaration(item)) && item.body === undefined);
        return (visible.length > 0 ? visible : nodes).some(hasJsDoc);
      })(),
      external: bindings.external(source) || filePath.startsWith("../"),
      exportedAs: aliases.map(({ name, subpath }) => ({ name, subpath })),
      filePath,
      kind,
      locations: nodes.map(location),
      moduleKind: moduleKinds.get(filePath),
      name,
      ...(parentKind === undefined ? {} : { parentKind, parentName }),
      qualifiedName,
      static: isStatic,
    };
  }).sort((left, right) => `${left.filePath}:${left.line}:${left.name}`.localeCompare(`${right.filePath}:${right.line}:${right.name}`));
};
