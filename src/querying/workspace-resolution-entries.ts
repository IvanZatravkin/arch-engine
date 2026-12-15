/** Purpose: List the module specifiers a source file contributes to resolution when no compiler program has supplied them. */
import { ts } from "ts-morph";

interface InternalSourceFile extends ts.SourceFile {
  readonly imports?: readonly ts.StringLiteralLike[];
  readonly moduleAugmentations?: readonly ts.ModuleName[];
  readonly ambientModuleNames?: readonly string[];
}

/** Use the program's lists when they exist; otherwise walk the AST with the same ambient and augmentation rules. */
export const collectResolutionEntries = (source: ts.SourceFile): readonly ts.StringLiteralLike[] => {
  const internal = source as InternalSourceFile;
  if (internal.imports !== undefined) {
    const ambient = new Set(internal.ambientModuleNames ?? []);
    const augmentations = (internal.moduleAugmentations ?? []).filter((node): node is ts.StringLiteral => ts.isStringLiteral(node));
    return [...internal.imports, ...augmentations].filter((entry) => !ambient.has(entry.text));
  }
  const staticEntries: ts.StringLiteralLike[] = [];
  const dynamicEntries: ts.StringLiteralLike[] = [];
  const augmentations: ts.StringLiteralLike[] = [];
  const ambientNames = new Set<string>();
  const externalModule = ts.isExternalModule(source);
  const jsFile = (source.flags & ts.NodeFlags.JavaScriptFile) !== 0;
  const isRelative = (text: string) => text.startsWith("./") || text.startsWith("../") || text === "." || text === "..";
  const visit = (node: ts.Node, inAmbient: boolean): void => {
    const literal = (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) ? node.moduleSpecifier
      : ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) ? node.moduleReference.expression : undefined;
    if (literal !== undefined && ts.isStringLiteralLike(literal) && (!inAmbient || !isRelative(literal.text))) staticEntries.push(literal);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteralLike(node.argument.literal)) dynamicEntries.push(node.argument.literal);
    else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (jsFile && ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
      if (node.arguments[0] !== undefined && ts.isStringLiteralLike(node.arguments[0])) dynamicEntries.push(node.arguments[0]);
    } else if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name) && (inAmbient || (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Ambient) !== 0 || source.isDeclarationFile)) {
      // A top-level declare module in a declaration file defines that module itself, even when the file is an external module.
      if (!inAmbient && source.isDeclarationFile) ambientNames.add(node.name.text);
      else if (externalModule || (inAmbient && !isRelative(node.name.text))) augmentations.push(node.name);
      if (node.body !== undefined) ts.forEachChild(node.body, (child) => visit(child, true));
      return;
    }
    ts.forEachChild(node, (child) => visit(child, inAmbient));
  };
  visit(source, false);
  return [...staticEntries, ...dynamicEntries, ...augmentations].filter((entry) => !ambientNames.has(entry.text));
};
