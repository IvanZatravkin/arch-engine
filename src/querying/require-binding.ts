/** Purpose: Distinguish bare loader calls from local bindings without changing compiler inputs. */
import { Node, SyntaxKind, VariableDeclarationKind, ts, type Identifier } from "ts-morph";

import { projectResolutionHost } from "./source-resolution";

const lexicalScope = (node: Node): Node => node.getFirstAncestorOrThrow((ancestor) =>
  Node.isBlock(ancestor) || Node.isModuleBlock(ancestor) || Node.isSourceFile(ancestor) || Node.isCaseBlock(ancestor) ||
  Node.isForStatement(ancestor) || Node.isForInStatement(ancestor) || Node.isForOfStatement(ancestor),
);

const functionScope = (node: Node): Node => {
  const owner = node.getFirstAncestorOrThrow((ancestor) =>
    Node.isFunctionLikeDeclaration(ancestor) || Node.isClassStaticBlockDeclaration(ancestor) || Node.isModuleBlock(ancestor) || Node.isSourceFile(ancestor),
  );
  return Node.isFunctionLikeDeclaration(owner) ? owner.getFirstChildByKindOrThrow(SyntaxKind.Block) : owner;
};

const wrapperRedeclaration = (node: Node): boolean => {
  if (!Node.isVariableDeclaration(node) || node.getInitializer() || Node.isCatchClause(node.getParent())) return false;
  const list = node.getFirstAncestorByKindOrThrow(SyntaxKind.VariableDeclarationList);
  if (list.getDeclarationKind() !== VariableDeclarationKind.Var || !Node.isSourceFile(functionScope(node)) ||
    Node.isForInStatement(list.getParent()) || Node.isForOfStatement(list.getParent())) return false;
  const source = node.getSourceFile();
  const options = source.getProject().getCompilerOptions();
  const format = ts.getImpliedNodeFormatForFile(source.getFilePath(), undefined, projectResolutionHost(source.getProject()), { moduleResolution: ts.ModuleResolutionKind.NodeNext });
  const commonJsEmit = options.module === ts.ModuleKind.CommonJS ||
    (options.module !== undefined && options.module >= ts.ModuleKind.Node16 && options.module <= ts.ModuleKind.NodeNext);
  return format === ts.ModuleKind.CommonJS && (!ts.isExternalModule(source.compilerNode) ||
    commonJsEmit && source.getProject().getProgram().compilerObject.getSourceFile(source.getFilePath()) === source.compilerNode);
};

const strictContext = (node: Node): boolean => {
  const source = node.getSourceFile();
  const options = source.getProject().getCompilerOptions();
  if (ts.isExternalModule(source.compilerNode) ||
    ts.getImpliedNodeFormatForFile(source.getFilePath(), undefined, projectResolutionHost(source.getProject()), { moduleResolution: ts.ModuleResolutionKind.NodeNext }) === ts.ModuleKind.ESNext ||
    ([ts.ScriptKind.TS, ts.ScriptKind.TSX].includes(source.getScriptKind()) && (options.alwaysStrict ?? options.strict))) return true;
  return [node, ...node.getAncestors()].some((ancestor) => {
    if (Node.isClassDeclaration(ancestor) || Node.isClassExpression(ancestor)) return true;
    if (!Node.isSourceFile(ancestor) && !Node.isModuleBlock(ancestor) && !(Node.isBlock(ancestor) && Node.isFunctionLikeDeclaration(ancestor.getParent()))) return false;
    for (const statement of ancestor.getStatements()) {
      if (!Node.isExpressionStatement(statement) || !Node.isStringLiteral(statement.getExpression())) return false;
      if (["\"use strict\"", "'use strict'"].includes(statement.getExpression().getText())) return true;
    }
    return false;
  });
};

const bindingScope = (name: Identifier): Node | undefined => {
  const declaration = name.getParentOrThrow();
  if (wrapperRedeclaration(declaration)) return undefined;
  if (Node.isBindingElement(declaration) && declaration.getNameNode() !== name) return undefined;
  if (Node.isBindingElement(declaration) || Node.isVariableDeclaration(declaration) || Node.isParameterDeclaration(declaration)) {
    if (!Node.isBindingElement(declaration) && declaration.getNameNode() !== name) return undefined;
    const binding = Node.isBindingElement(declaration)
      ? declaration.getFirstAncestorOrThrow((ancestor) => Node.isVariableDeclaration(ancestor) || Node.isParameterDeclaration(ancestor))
      : declaration;
    if (Node.isParameterDeclaration(binding)) return binding.getParentOrThrow();
    if (Node.isCatchClause(binding.getParent())) return binding.getParentOrThrow();
    const list = binding.getFirstAncestorByKindOrThrow(SyntaxKind.VariableDeclarationList);
    if (list.getDeclarationKind() !== VariableDeclarationKind.Var) return lexicalScope(list);
    return functionScope(list);
  }
  if ((Node.isFunctionExpression(declaration) || Node.isClassExpression(declaration)) && declaration.getNameNode() === name) return declaration;
  if ((Node.isFunctionDeclaration(declaration) || Node.isClassDeclaration(declaration)) && declaration.getNameNode() === name) {
    return lexicalScope(declaration);
  }
  if (Node.isImportClause(declaration) && declaration.getDefaultImport() === name ||
    Node.isNamespaceImport(declaration) ||
    Node.isImportSpecifier(declaration) && (declaration.getAliasNode() ?? declaration.getNameNode()) === name) {
    return name.getSourceFile();
  }
  return undefined;
};

// A local binding needs an identifier outside the callee position. Avoid starting
// the checker for files whose only occurrences are bare loader calls.
const mayBindRequire = (node: ts.Node): boolean => {
  if (ts.isIdentifier(node) && node.text === "require") {
    return !ts.isCallExpression(node.parent) || node.parent.expression !== node;
  }
  return ts.forEachChild(node, mayBindRequire) ?? false;
};

const localBindings = (name: Identifier): Node[] => {
  const source = name.getSourceFile();
  const program = source.getProject().getProgram().compilerObject;
  if (program.getSourceFile(source.getFilePath()) === source.compilerNode) {
    return name.getSymbol()?.getDeclarations().filter((declaration) =>
      declaration.getSourceFile() === source && !wrapperRedeclaration(declaration) &&
      ![declaration, ...declaration.getAncestors()].some((ancestor) => Node.isAmbientable(ancestor) && ancestor.isAmbient()),
    ) ?? [];
  }
  // JavaScript excluded by allowJs has no checker binding. The innermost lexical scope wins.
  const bindings = new Map<Node, Node>();
  for (const candidate of source.getDescendantsOfKind(SyntaxKind.Identifier)) {
    if (candidate.getText() !== name.getText()) continue;
    const scope = bindingScope(candidate);
    if (scope) bindings.set(scope, candidate.getParentOrThrow());
  }
  const scope = name.getFirstAncestor((ancestor) => bindings.has(ancestor));
  return scope ? [bindings.get(scope)!] : [];
};

const nodeModule = (node: Node | undefined): boolean =>
  Node.isStringLiteral(node) && ["module", "node:module"].includes(node.getLiteralValue());

const importsFactory = (declaration: Node, member: boolean): boolean => {
  const imported = declaration.getAncestors().find(Node.isImportDeclaration);
  if (imported) {
    if (imported.isTypeOnly() || !nodeModule(imported.getModuleSpecifier())) return false;
    return member
      ? Node.isNamespaceImport(declaration) || Node.isImportClause(declaration)
      : Node.isImportSpecifier(declaration) && !declaration.isTypeOnly() && declaration.getName() === "createRequire";
  }
  if (Node.isImportEqualsDeclaration(declaration)) {
    const reference = declaration.getModuleReference();
    return member && !declaration.isTypeOnly() && Node.isExternalModuleReference(reference) && nodeModule(reference.getExpression());
  }
  const variable = Node.isBindingElement(declaration) ? declaration.getParent().getParent() : declaration;
  if (!Node.isVariableDeclaration(variable)) return false;
  const init = variable.getInitializer();
  if (!Node.isCallExpression(init) || !nodeModule(init.getArguments()[0])) return false;
  const loader = init.getExpression();
  if (!Node.isIdentifier(loader) || loader.getText() !== "require" || localBindings(loader).length) return false;
  return member ? declaration === variable : Node.isBindingElement(declaration) &&
    (declaration.getPropertyNameNode()?.getText() ?? declaration.getName()) === "createRequire";
};

const isNodeLoader = (binding: Node): boolean => {
  if (!Node.isVariableDeclaration(binding)) return false;
  const init = binding.getInitializer();
  if (!Node.isCallExpression(init)) return false;
  const factory = init.getExpression();
  const member = Node.isPropertyAccessExpression(factory) && factory.getName() === "createRequire";
  const local = member ? factory.getExpression() : factory;
  return Node.isIdentifier(local) && localBindings(local).some((declaration) => importsFactory(declaration, member));
};

export const requireIsShadowed = (name: Identifier): boolean => {
  if (name.getAncestors().some((ancestor) => Node.isWithStatement(ancestor) &&
    ancestor.getStatement().containsRange(name.getStart(), name.getEnd()))) {
    throw new Error(`Cannot analyze require binding in ${name.getSourceFile().getFilePath()}: with statement has runtime-dependent scope.`);
  }
  const source = name.getSourceFile();
  if (!mayBindRequire(source.compilerNode)) return false;
  const functions = source.getDescendantsOfKind(SyntaxKind.FunctionDeclaration).filter((declaration) => declaration.getName() === "require");
  for (const declaration of functions) {
    const parent = declaration.getParentOrThrow();
    if (!Node.isBlock(parent) && !Node.isModuleBlock(parent) && !Node.isSourceFile(parent) && !Node.isCaseClause(parent) && !Node.isDefaultClause(parent) &&
      functionScope(declaration).containsRange(name.getStart(), name.getEnd())) {
      throw new Error(`Cannot analyze require binding in ${source.getFilePath()}: conditional function declaration require has Annex B scope.`);
    }
  }
  const bindings = localBindings(name);
  if (bindings.length) return !bindings.some(isNodeLoader);
  for (const declaration of functions) {
    if (strictContext(declaration)) continue;
    const parent = declaration.getParentOrThrow();
    const scope = functionScope(declaration);
    // Node's CommonJS wrapper already has a require parameter; Annex B cannot add a var over it.
    if (Node.isSourceFile(scope) || Node.isSourceFile(parent) ||
      Node.isBlock(parent) && Node.isFunctionLikeDeclaration(parent.getParent())) continue;
    if (scope.containsRange(name.getStart(), name.getEnd())) {
      throw new Error(`Cannot analyze require binding in ${source.getFilePath()}: non-strict block-level function require has Annex B scope.`);
    }
  }
  return false;
};
