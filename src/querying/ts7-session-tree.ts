/** Purpose: Project source-tree facts from the same syntax and final bindings as the review evidence. */
import * as astNs from "typescript7/ast";
import type { CallExpression, NewExpression, Node, Statement, VariableDeclaration } from "typescript7/ast";

import type { QueryContext } from "./index";
import type { collectReviewTree } from "./review-evidence";
import type {
  ClassFact, ExportFact, InheritanceFact, SourceDeclarationFact,
  SourceModuleFact, SymbolDeclarationRef,
} from "./source-tree-facts";
import { selected, topLevel } from "./ts7-evidence/declarations";
import { createSiteResolution, resolvedTarget, sourceKindOf, toDeclarationRef } from "./ts7-evidence/origins";
import type { QuerySession } from "./ts7-session";
import { callLiteralsOf, objectMapsOf } from "./ts7-session-expressions";
import type { DeclRef, TypeScriptEvidence } from "./typescript-evidence";

const {
  SyntaxKind, isCallExpression, isClassLikeDeclaration, isEnumMember, isExportDeclaration,
  isExpressionStatement, isIdentifier, isImportDeclaration, isNewExpression, isSourceFile,
  isStringLiteral, isVariableDeclaration,
} = astNs;
const { AbstractKeyword, ExtendsKeyword } = SyntaxKind;

type Review = ReturnType<typeof collectReviewTree>;

const key = (ref: DeclRef) => `${ref.file}\0${ref.start}\0${ref.kind}`;

const exportBindings = (evidence: TypeScriptEvidence) => {
  const declarations = new Map(evidence.declarations.map((item) => [key(item.ref), item]));
  const local = new Map<string, Set<string>>();
  const exports: ExportFact[] = [];
  const seen = new Set<string>();
  for (const { file, exports: bindings } of evidence.modules) {
    for (const { name, target, location, typeOnly } of bindings) {
      const derived = target && declarations.get(key(target));
      if (target?.file === file) {
        const id = key(target);
        local.set(id, (local.get(id) ?? new Set()).add(name));
      }
      const at = location ?? derived?.location;
      if (!at) continue;
      const id = JSON.stringify([file, name, target?.file, target?.name]);
      if (seen.has(id)) continue;
      seen.add(id);
      exports.push({
        sourceFile: file, exportedName: name, target: target && toDeclarationRef(target),
        kind: target?.file === file ? "local" : "re-export",
        typeOnly: typeOnly || target?.kind === "type" || target?.kind === "interface",
        line: at.line, column: at.column,
      });
    }
  }
  return { declarations, local, exports };
};

const isPassThrough = (node: Statement) =>
  isExportDeclaration(node) || isImportDeclaration(node) ||
  (isExpressionStatement(node) && isStringLiteral(node.expression));

export const projectReviewTree = (
  context: QueryContext, session: QuerySession, inputs: readonly SourceModuleFact[], review: Review,
) => {
  const { declarations, local, exports } = exportBindings(review.typescriptEvidence);
  const resolution = createSiteResolution(review.index, review.sites, review.answers, review.dynamic);
  const classes: ClassFact[] = [];
  const inheritance: InheritanceFact[] = [];
  const groups = new Map<string, SourceDeclarationFact[]>();
  const owners = new Map<Node, SymbolDeclarationRef>();
  const variables: VariableDeclaration[] = [];
  const calls: (CallExpression | NewExpression)[] = [];
  for (const node of review.nodes) {
    if (isSourceFile(node)) {
      const filePath = session.pathOf(node)!;
      groups.set(filePath, []);
      owners.set(node, { filePath, kind: "module", name: "<module>", line: 1, column: 1 });
      continue;
    }
    if (context.includeSymbolRelations && (isCallExpression(node) || isNewExpression(node))) calls.push(node);
    // A binding pattern owns syntax (including its initializer), but it is
    // not a named declaration that can prove the identity of any of its bindings.
    const pattern = isVariableDeclaration(node) && !isIdentifier(node.name) && topLevel(node) ? node : undefined;
    if (!pattern && !selected(node, context.includeNestedDeclarations, context.includeSymbolRelations, owners)) continue;
    const ref = review.declarationAt(node);
    const span = session.positionOf(node);
    const { file: filePath, line, column, endLine, endColumn } = span;
    const member = isEnumMember(node) ? node.name.getText() : undefined;
    const name = ref?.name ?? member ?? pattern?.name.getText();
    if (name === undefined) continue;
    const qualifiedName = ref?.qualifiedName ?? (pattern ? name : `${owners.get(node.parent)!.name}.${name}`);
    const owner = {
      filePath, name, kind: ref ? sourceKindOf(ref.kind) : pattern ? "variable" : "member",
      ...(qualifiedName === name ? {} : { qualifiedName }), line, column,
      ...(context.includeEndPositions ? { endLine, endColumn } : {}),
    } satisfies SymbolDeclarationRef;
    owners.set(node, owner);
    const names = ref && local.get(key(ref));
    const exported = names !== undefined;
    const signature = pattern ? pattern.name.getText() : ref && declarations.get(key(ref))?.signature;
    groups.get(filePath)!.push({
      ...owner, exported, defaultExport: names?.has("default") ?? false,
      ...(context.includeDeclarationSignatures ? { signature: signature ?? node.getText() } : {}),
    });
    if (isVariableDeclaration(node)) variables.push(node);
    if (isClassLikeDeclaration(node) && ref) {
      const derived = toDeclarationRef(ref);
      classes.push({
        filePath, name, ...(qualifiedName === name ? {} : { qualifiedName }), line, column, exported,
        abstract: node.getModifiers()?.some(({ kind }) => kind === AbstractKeyword) ?? false,
      });
      for (const clause of node.heritageClauses ?? []) {
        const kind = clause.token === ExtendsKeyword ? "extends" : "implements";
        if (kind === "implements" && !context.includeHeritageKinds) continue;
        for (const element of clause.types) {
          const at = session.positionOf(element);
          const resolved = resolvedTarget(element, resolution);
          const target = resolved && session.declarationAt(resolved);
          inheritance.push({
            derived, base: target && toDeclarationRef(target), baseText: element.getText(), resolved: target !== undefined,
            line: at.line, column: at.column, ...(context.includeHeritageKinds ? { kind } : {}),
          });
        }
      }
    }
  }
  const modules = inputs.map((input) => {
    const source = session.sourceFor(input.filePath)!;
    const entries = groups.get(input.filePath)!;
    if (context.includeSymbolRelations) {
      entries.push({ ...owners.get(source)!, kind: "module", exported: false, defaultExport: false });
    }
    return {
      ...input,
      ast: {
        declarations: entries, exportedDeclarations: entries.filter(({ exported }) => exported),
        passThrough: source.statements.every(isPassThrough),
      },
    };
  });
  return {
    modules, declarations: modules.flatMap(({ ast }) => ast.declarations), classes, inheritance, exports,
    objectMaps: objectMapsOf(session, variables, resolution, (node) => {
      const ref = session.declarationAt(node);
      return ref && { filePath: ref.file, name: ref.name, exported: local.has(key(ref)) };
    }, (node) => {
      const ref = session.declarationAt(node);
      return ref && toDeclarationRef(ref);
    }, session.positionOf),
    ...(context.includeSymbolRelations ? {
      symbolRelations: review.symbolRelations,
      callLiterals: callLiteralsOf(session, calls, owners, context.includeEndPositions),
    } : {}),
  };
};
