/** Purpose: Resolve authored exports and preserve their declaration provenance. */
import path from "node:path";

import { Node, ts, type Project, type SourceFile } from "ts-morph";
import type { QueryContext } from "../index";
import type { PackageAliasFact, PackageDeclarationFact, PackageEntryFact } from "./types";

const relative = (value: string): string => value.replaceAll("\\", "/");
const positionOf = (source: ts.SourceFile, node: ts.Node): { column: number; endColumn: number; endLine: number; line: number } => {
  const { character, line } = source.getLineAndCharacterOfPosition(node.getStart(source));
  const end = source.getLineAndCharacterOfPosition(node.getEnd());
  return { column: character + 1, endColumn: end.character + 1, endLine: end.line + 1, line: line + 1 };
};

const exportAliasLocations = (source: SourceFile, declaration: Node, name: string, subpath: string, module: string,
  rootDirectory: string): PackageAliasFact[] => {
  const locations: PackageAliasFact[] = [];
  for (const exportDeclaration of source.getExportDeclarations()) {
    for (const specifier of exportDeclaration.getNamedExports()) {
      if ((specifier.getAliasNode()?.getText() ?? specifier.getName()) === name) locations.push({
        filePath: relative(path.relative(rootDirectory, source.getFilePath())), module, name, subpath,
        ...positionOf(source.compilerNode, specifier.compilerNode),
      });
    }
  }
  if (locations.length === 0) {
    const declarationSource = declaration.getSourceFile();
    locations.push({
      filePath: relative(path.relative(rootDirectory, declarationSource.getFilePath())), module, name, subpath,
      ...positionOf(declarationSource.compilerNode, declaration.compilerNode),
    });
  }
  return locations;
};

const hasJsDoc = (node: Node): boolean => ts.getJSDocCommentsAndTags(node.compilerNode).some((doc) =>
  (ts.getTextOfJSDocComment(doc.comment)?.trim().length ?? 0) > 0 || (ts.isJSDoc(doc) && (doc.tags?.length ?? 0) > 0));

const declarationKindOf = (node: Node): PackageDeclarationFact["kind"] => {
  if (Node.isClassDeclaration(node) || Node.isClassExpression(node)) return "class";
  if (Node.isEnumDeclaration(node)) return "enum";
  if (Node.isFunctionDeclaration(node) || Node.isFunctionExpression(node) || Node.isArrowFunction(node)) return "function";
  if (Node.isInterfaceDeclaration(node)) return "interface";
  if (Node.isModuleDeclaration(node)) return "namespace";
  if (Node.isTypeAliasDeclaration(node)) return "type";
  if (Node.isVariableDeclaration(node) || Node.isExportAssignment(node)) return "variable";
  return "member";
};

const publicMember = (node: Node): boolean => {
  if (Node.isConstructorDeclaration(node)) return false;
  const modifiers = ts.canHaveModifiers(node.compilerNode) ? ts.getModifiers(node.compilerNode) ?? [] : [];
  return !modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.PrivateKeyword || modifier.kind === ts.SyntaxKind.ProtectedKeyword) &&
    !(Node.hasName(node) && node.getName().startsWith("#"));
};

const isSurfaceMember = (node: Node): boolean => Node.isMethodDeclaration(node) || Node.isMethodSignature(node) ||
  Node.isPropertyDeclaration(node) || Node.isPropertySignature(node) || Node.isGetAccessorDeclaration(node) ||
  Node.isSetAccessorDeclaration(node) || Node.isEnumMember(node) || Node.isParameterDeclaration(node);

const memberNodesOf = (node: Node): Node[] => {
  if (Node.isClassDeclaration(node) || Node.isClassExpression(node) || Node.isInterfaceDeclaration(node) || Node.isEnumDeclaration(node)) {
    const members: Node[] = [];
    for (const member of node.getMembers()) {
      if (!isSurfaceMember(member) || !publicMember(member)) continue;
      if (Node.isMethodDeclaration(member)) members.push(...member.getOverloads());
      members.push(member);
    }
    const parameters = Node.isClassDeclaration(node) || Node.isClassExpression(node)
      ? node.getConstructors().flatMap((constructor) => constructor.getParameters().filter((parameter) =>
        ts.canHaveModifiers(parameter.compilerNode) && (ts.getModifiers(parameter.compilerNode) ?? []).some((modifier) =>
          modifier.kind === ts.SyntaxKind.PublicKeyword || modifier.kind === ts.SyntaxKind.ReadonlyKeyword) && publicMember(parameter)))
      : [];
    return [...members, ...parameters];
  }
  return [];
};

export const collectPackageDeclarations = (
  entries: readonly PackageEntryFact[], context: QueryContext, project: Project,
  ambiguousExports: readonly { readonly filePath: string; readonly name: string }[],
): PackageDeclarationFact[] => {
  const ambiguous = new Set(ambiguousExports.map(({ filePath, name }) => `${filePath}\u0000${name}`));
  const moduleKinds = new Map(context.sourceModules.map(({ filePath, kind }) => [relative(filePath), kind]));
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
    const name = Node.hasName(node) ? node.getName() : alias.name;
    const kind = parent === undefined ? declarationKindOf(node) : "member";
    const qualifiedName = parent === undefined ? name : `${parent.name}.${name}`;
    const filePath = relative(path.relative(context.rootDirectory, node.getSourceFile().getFilePath()));
    const isStatic = Node.isMethodDeclaration(node) || Node.isPropertyDeclaration(node) || Node.isGetAccessorDeclaration(node) ||
      Node.isSetAccessorDeclaration(node) ? node.isStatic() : false;
    const key = parent === undefined
      ? `${filePath}:${Node.isFunctionDeclaration(node) ? `${kind}:${name}` : node.getStart()}`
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
        const memberName = Node.hasName(member) ? member.getName() : member.getKindName();
        add(member, { ...alias, name: `${alias.name}.${memberName}` }, { kind, name });
      }
  };
  const visit = (source: SourceFile, subpath: string, prefix: string, entryModule: string, ancestors: ReadonlySet<SourceFile>): void => {
    if (ancestors.has(source)) return;
    const filePath = relative(path.relative(context.rootDirectory, source.getFilePath()));
    for (const [name, nodes] of source.getExportedDeclarations()) for (const node of nodes) {
      if (ambiguous.has(`${filePath}\u0000${name}`)) continue;
      if (Node.isSourceFile(node) && !node.isInNodeModules()) {
        visit(node, subpath, `${prefix}${name}.`, entryModule, new Set([...ancestors, source]));
        continue;
      }
      const exportedName = `${prefix}${name}`;
      const aliases = exportAliasLocations(source, node, name, subpath, entryModule, context.rootDirectory)
        .map((alias) => ({ ...alias, name: `${prefix}${alias.name}` }));
      for (const alias of aliases.length === 0 ? [{
        ...positionOf(node.getSourceFile().compilerNode, node.compilerNode),
        filePath: relative(path.relative(context.rootDirectory, node.getSourceFile().getFilePath())),
        module: entryModule, name: exportedName, subpath,
      }] : aliases) add(node, alias);
    }
  };
  for (const entry of entries) {
    if (entry.state !== "resolved" || entry.module === undefined) continue;
    const source = project.getSourceFile(context.files.absolute(entry.module));
    if (source !== undefined) visit(source, entry.subpath, "", entry.module, new Set());
  }
  return [...groups].map(([, { aliases, kind, name, nodes, parentKind, parentName, qualifiedName, static: isStatic }]) => {
    const node = nodes[0]!;
    const source = node.getSourceFile();
    const filePath = relative(path.relative(context.rootDirectory, source.getFilePath()));
    const { character, line } = source.compilerNode.getLineAndCharacterOfPosition(node.getStart());
    const end = source.compilerNode.getLineAndCharacterOfPosition(node.getEnd());
    return {
      aliases,
      column: character + 1,
      documented: (() => {
        const visible = nodes.filter((item) =>
          (Node.isMethodDeclaration(item) || Node.isFunctionDeclaration(item)) && item.getBody() === undefined);
        return (visible.length > 0 ? visible : nodes).some(hasJsDoc);
      })(),
      external: source.isInNodeModules() || relative(path.relative(context.rootDirectory, source.getFilePath())).startsWith("../"),
      endColumn: end.character + 1,
      endLine: end.line + 1,
      exportedAs: aliases.map(({ name, subpath }) => ({ name, subpath })),
      filePath,
      kind,
      line: line + 1,
      locations: nodes.map((item) => positionOf(item.getSourceFile().compilerNode, item.compilerNode)),
      moduleKind: moduleKinds.get(filePath),
      name,
      ...(parentKind === undefined ? {} : { parentKind, parentName }),
      qualifiedName,
      static: isStatic,
    };
  }).sort((left, right) => `${left.filePath}:${left.line}:${left.name}`.localeCompare(`${right.filePath}:${right.line}:${right.name}`));
};
