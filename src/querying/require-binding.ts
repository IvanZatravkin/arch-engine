/** Purpose: Resolve loader shadowing through raw symbols, or lexical scopes in syntax-only JS. */
import * as astNs from "typescript7/ast";
import type { Identifier, Node, SourceFile, StringLiteralLikeNode } from "typescript7/ast";
import { ModuleKind } from "typescript7/sync";

import type { Ts7Host } from "./ts7-host";
import { impliedFormat } from "./ts7-resolution-plan";
import { hostForSession, type QuerySession } from "./ts7-session";
import { isChecked } from "./ts7-session-syntax";

const {
  NodeFlags, ScriptKind, SyntaxKind, findAncestor, isBindingElement, isBlock,
  isCallExpression, isCaseBlock, isCaseClause, isCatchClause, isClassDeclaration,
  isClassExpression, isClassLikeDeclaration, isClassStaticBlockDeclaration, isDefaultClause,
  isExpressionStatement, isExternalModule, isExternalModuleReference, isForInStatement,
  isForOfStatement, isForStatement, isFunctionDeclaration, isFunctionExpression,
  isFunctionLikeDeclaration, isIdentifier, isImportClause, isImportDeclaration,
  isImportEqualsDeclaration, isImportSpecifier, isModuleBlock, isNamespaceImport,
  isParameterDeclaration, isPropertyAccessExpression, isSourceFile, isStringLiteral,
  isStringLiteralLikeNode, isVariableDeclaration, isVariableDeclarationList, isWithStatement,
} = astNs;
const { TypeKeyword } = SyntaxKind;

type Bindings = (name: Identifier) => readonly Node[];

export function importLiteral(node: Node): StringLiteralLikeNode | undefined {
  const declaration = findAncestor(node, (item) => isImportDeclaration(item) || isImportEqualsDeclaration(item));
  if (!declaration) return undefined;
  const literal = isImportDeclaration(declaration) ? declaration.moduleSpecifier :
    isImportEqualsDeclaration(declaration) && isExternalModuleReference(declaration.moduleReference)
      ? declaration.moduleReference.expression : undefined;
  return literal && isStringLiteralLikeNode(literal) ? literal : undefined;
}

const isNodeModule = (literal?: Node) =>
  literal && isStringLiteral(literal) && ["module", "node:module"].includes(literal.text);

function isNodeLoader(binding: Node, localBindings: Bindings): boolean {
  if (!isVariableDeclaration(binding) || !binding.initializer || !isCallExpression(binding.initializer)) return false;
  const factory = binding.initializer.expression;
  const member = isPropertyAccessExpression(factory) && factory.name.getText() === "createRequire";
  const local = member ? factory.expression : factory;
  if (!isIdentifier(local)) return false;
  return localBindings(local).some((declaration) => {
    if (isNodeModule(importLiteral(declaration))) {
      if (findAncestor(declaration, (item) => isImportClause(item) &&
        item.phaseModifier === TypeKeyword || isImportEqualsDeclaration(item) && item.isTypeOnly)) return false;
      return member ? isNamespaceImport(declaration) || isImportClause(declaration) ||
        isImportEqualsDeclaration(declaration) : isImportSpecifier(declaration) && !declaration.isTypeOnly &&
        (declaration.propertyName ?? declaration.name).text === "createRequire";
    }
    const variable = isBindingElement(declaration) ? declaration.parent.parent : declaration;
    if (!isVariableDeclaration(variable) || !variable.initializer || !isCallExpression(variable.initializer)) return false;
    const loader = variable.initializer.expression;
    if (!isIdentifier(loader) || loader.text !== "require" || !isNodeModule(variable.initializer.arguments[0])) return false;
    if (localBindings(loader).length) return false;
    return member ? variable === declaration : isBindingElement(declaration) &&
      (declaration.propertyName ?? declaration.name)?.getText() === "createRequire";
  });
}

function externalModule(source: SourceFile): boolean {
  if (!isExternalModule(source)) return false;
  // Forced module detection isolates a JS script in the program without making it strict
  // at runtime. CommonJS loader detection alone also leaves the wrapper non-strict.
  if (!(source.flags & NodeFlags.JavaScriptFile)) return true;
  const indicator = source.externalModuleIndicator;
  return indicator !== true && indicator !== source.commonJsModuleIndicator;
}

function strictContext(node: Node, host: Ts7Host): boolean {
  const source = node.getSourceFile();
  const strict = host.options.alwaysStrict ?? host.options.strict ?? true;
  if (externalModule(source) || impliedFormat(host, source) === ModuleKind.ESNext ||
    (strict && (source.scriptKind === ScriptKind.TS || source.scriptKind === ScriptKind.TSX))) return true;
  for (let current = node.parent; current; current = current.parent) {
    if (isClassLikeDeclaration(current)) return true;
    if (!isSourceFile(current) && !isModuleBlock(current) &&
      !(isBlock(current) && isFunctionLikeDeclaration(current.parent))) continue;
    for (const statement of current.statements) {
      if (!isExpressionStatement(statement) || !isStringLiteral(statement.expression)) break;
      if (["\"use strict\"", "'use strict'"].includes(statement.expression.getText())) return true;
    }
  }
  return false;
}

const functionScope = (node: Node) => findAncestor(node.parent, (item) => isSourceFile(item) ||
  isModuleBlock(item) || isClassStaticBlockDeclaration(item) ||
  (isBlock(item) && isFunctionLikeDeclaration(item.parent)));

const lexicalScope = (node: Node) => findAncestor(node.parent, (item) => isBlock(item) ||
  isModuleBlock(item) || isSourceFile(item) || isCaseBlock(item) ||
  isForStatement(item) || isForInStatement(item) || isForOfStatement(item));

function bindingScope(name: Identifier): Node | undefined {
  const decl = name.parent;
  if (isBindingElement(decl) || isParameterDeclaration(decl) || isVariableDeclaration(decl)) {
    if (decl.name !== name) return undefined;
    const owner = findAncestor(decl, (item) => isParameterDeclaration(item) || isVariableDeclaration(item));
    if (!owner) return undefined;
    if (isParameterDeclaration(owner) || isCatchClause(owner.parent)) return owner.parent;
    return (owner.parent.flags & NodeFlags.BlockScoped) ? lexicalScope(owner) : functionScope(owner);
  }
  if ((isFunctionExpression(decl) || isClassExpression(decl)) && decl.name === name) return decl;
  if ((isFunctionDeclaration(decl) || isClassDeclaration(decl)) && decl.name === name) return lexicalScope(decl);
  if ((isImportClause(decl) || isImportSpecifier(decl) || isNamespaceImport(decl) ||
    isImportEqualsDeclaration(decl)) && decl.name === name) return name.getSourceFile();
  return undefined;
}

function wrapperRedeclaration(node: Node, host: Ts7Host): boolean {
  if (!isVariableDeclaration(node) || node.initializer || !isVariableDeclarationList(node.parent) ||
    (node.parent.flags & NodeFlags.BlockScoped) || isForInStatement(node.parent.parent) ||
    isForOfStatement(node.parent.parent)) return false;
  const scope = functionScope(node);
  if (!scope || !isSourceFile(scope) || impliedFormat(host, scope) !== ModuleKind.CommonJS) return false;
  const kind = host.options.module;
  const commonJs = kind === ModuleKind.CommonJS ||
    (kind !== undefined && kind >= ModuleKind.Node16 && kind <= ModuleKind.NodeNext);
  return !externalModule(scope) || (commonJs && host.sources.get(host.files.relative(scope.fileName)!) === scope);
}

/** Resolve all the bare callees and possible createRequire factories in two ordered batches. */
export function loaderBindings(session: QuerySession, nodes: readonly Node[]) {
  const host = hostForSession(session);
  const conditional = new Set<Node>();
  const block = new Set<Node>();
  const lexical = new Map<Node, Map<string, Node[]>>();
  const requests: Identifier[] = [];
  const loaders: Identifier[] = [];
  const unchecked = new Set<SourceFile>();
  const possibleBindings = new Set<SourceFile>();
  for (const node of nodes) {
    if (!isIdentifier(node) || node.text !== "require") continue;
    if (isCallExpression(node.parent) && node.parent.expression === node) loaders.push(node);
    else possibleBindings.add(node.getSourceFile());
  }
  if (!loaders.length) return new Set<Identifier>();
  // A file with only bare require calls needs no checker symbols or declaration handles.
  for (const source of possibleBindings) if (!isChecked(session, source)) unchecked.add(source);
  for (const node of nodes) {
    if (isFunctionDeclaration(node) && node.name?.text === "require") {
      const parent = node.parent;
      if (isSourceFile(parent) || isModuleBlock(parent) ||
        (isBlock(parent) && isFunctionLikeDeclaration(parent.parent))) continue;
      const scope = functionScope(node);
      if (!scope) continue;
      if (!isBlock(parent) && !isCaseClause(parent) && !isDefaultClause(parent)) conditional.add(scope);
      else if (!isSourceFile(scope) && !strictContext(node, host)) block.add(scope);
    }
    if (isVariableDeclaration(node) && isIdentifier(node.name) && node.name.text === "require" &&
      node.initializer && isCallExpression(node.initializer) && isChecked(session, node.getSourceFile())) {
      const factory = node.initializer.expression;
      const local = isPropertyAccessExpression(factory) ? factory.expression : factory;
      if (isIdentifier(local)) requests.push(local);
    }
    if (unchecked.size && isIdentifier(node) && unchecked.has(node.getSourceFile())) {
      const scope = bindingScope(node);
      if (!scope) continue;
      const names = lexical.get(scope) ?? new Map<string, Node[]>();
      if (!lexical.has(scope)) lexical.set(scope, names);
      names.set(node.text, [...(names.get(node.text) ?? []), node.parent]);
    }
  }
  for (const name of loaders) {
    const source = name.getSourceFile();
    if (possibleBindings.has(source) && !unchecked.has(source)) requests.push(name);
  }
  const symbols = session.symbols(requests);
  const unique = [...new Set(symbols.filter((symbol) => symbol !== undefined))];
  const groups = session.symbolDeclarations(unique);
  const declarations = new Map(unique.map((symbol, i) => [symbol, groups[i]]));
  const bindings = new Map(requests.map((name, i) => [name, symbols[i]]));
  const localBindings: Bindings = (name) => {
    const source = name.getSourceFile();
    const raw = bindings.get(name);
    const scope = unchecked.has(source) && findAncestor(name, (item) => lexical.get(item)?.has(name.text) === true);
    const candidates: readonly (Node | undefined)[] = scope ? lexical.get(scope)!.get(name.text)! : raw ? declarations.get(raw)! : [];
    if (candidates.includes(undefined)) throw new Error(`Cannot analyze require binding in ${source.fileName}: missing declaration.`);
    return candidates.filter((node): node is Node => !!node && node.getSourceFile() === source &&
      !(node.flags & NodeFlags.Ambient) && !wrapperRedeclaration(node, host));
  };
  const shadowed = new Set<Identifier>();
  for (const identifier of loaders) {
    const prefix = `Cannot analyze require binding in ${identifier.getSourceFile().fileName}`;
    if (findAncestor(identifier, (item) => !isSourceFile(item) && isWithStatement(item.parent) && item.parent.statement === item)) {
      throw new Error(`${prefix}: with statement has runtime-dependent scope.`);
    }
    if (findAncestor(identifier, (item) => conditional.has(item))) {
      throw new Error(`${prefix}: conditional function declaration require has Annex B scope.`);
    }
    const local = localBindings(identifier);
    if (local.length) {
      if (!local.some((node) => isNodeLoader(node, localBindings))) shadowed.add(identifier);
    } else if (findAncestor(identifier, (item) => block.has(item))) {
      throw new Error(`${prefix}: non-strict block-level function require has Annex B scope.`);
    }
  }
  return shadowed;
}
