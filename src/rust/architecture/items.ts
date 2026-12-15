/** Purpose: Collect Rust item declarations, struct/union/enum members, and recursive const/static initializers. */
import { isPositiveCfgTest, type RustSyntaxNode } from "../syntax";

import { attrContent, collectDocInfo, isOuterDocNode, type DocInfo } from "./attributes";
import { classifyExpr, collectInitializerTree } from "./initializers";
import { normalizeFragment } from "./signatures";
import {
  declarationIdentity, familyLimit, ownName, spanOf,
  visibilityFromModifier, visibilityOf,
  type Frame, type RustArchitectureDeclaration, type RustArchitectureLimit,
  type RustArchitectureMember, type RustArchitectureOptions, type RustArchitectureSite, type RustVariantKind,
} from "./support";

const ITEM_DECLARATION_KINDS: Readonly<Record<string, "struct" | "union" | "enum" | "type" | "const" | "static">> = {
  const_item: "const", enum_item: "enum", static_item: "static",
  struct_item: "struct", type_item: "type", union_item: "union",
};

const forEachMemberEntry = (
  body: RustSyntaxNode,
  parentInCfgTest: boolean,
  visitEntry: (child: RustSyntaxNode, doc: DocInfo, inCfgTest: boolean, visNode: RustSyntaxNode | undefined) => void,
): void => {
  let pendingAttrs: RustSyntaxNode[] = [];
  let pendingDocs: RustSyntaxNode[] = [];
  let pendingVis: RustSyntaxNode | undefined;
  for (const child of body.namedChildren) {
    if (child.type === "attribute_item") { pendingAttrs.push(child); continue; }
    if (child.type === "line_comment" || child.type === "block_comment") {
      if (isOuterDocNode(child)) pendingDocs.push(child);
      continue;
    }
    if (body.type === "ordered_field_declaration_list" && child.type === "visibility_modifier") {
      pendingVis = child;
      continue;
    }
    const doc = collectDocInfo([...pendingAttrs, ...pendingDocs], "outer");
    const inCfgTest = parentInCfgTest || pendingAttrs.some((attr) => isPositiveCfgTest(attrContent(attr)));
    visitEntry(child, doc, inCfgTest, pendingVis);
    pendingAttrs = [];
    pendingDocs = [];
    pendingVis = undefined;
  }
};

const collectStructFields = (
  body: RustSyntaxNode,
  parentIdentity: string,
  parentQualifiedName: string,
  parentInCfgTest: boolean,
  filePath: string,
  members: RustArchitectureMember[],
): void => {
  let tupleIndex = 0;
  forEachMemberEntry(body, parentInCfgTest, (child, doc, inCfgTest, visNode) => {
    if (body.type === "field_declaration_list" && child.type === "field_declaration") {
      const name = ownName(child);
      if (name === undefined) return;
      const span = spanOf(child, filePath);
      const qualifiedName = `${parentQualifiedName}.${name}`;
      const typeNode = child.childForFieldName("type");
      members.push({
        ...span, ...doc, identity: declarationIdentity(qualifiedName, span.line, span.column),
        inCfgTest, kind: "field", name, parentIdentity, parentQualifiedName, qualifiedName,
        ...(typeNode === null ? {} : { typeText: normalizeFragment(typeNode.text) }),
        visibility: visibilityOf(child),
      });
    } else if (body.type === "ordered_field_declaration_list") {
      const name = String(tupleIndex);
      tupleIndex += 1;
      const span = spanOf(child, filePath, visNode ?? child);
      const qualifiedName = `${parentQualifiedName}.${name}`;
      members.push({
        ...span, ...doc, identity: declarationIdentity(qualifiedName, span.line, span.column),
        inCfgTest, kind: "field", name, parentIdentity, parentQualifiedName, qualifiedName,
        typeText: normalizeFragment(child.text), visibility: visibilityFromModifier(visNode),
      });
    }
  });
};

const collectEnumVariants = (
  body: RustSyntaxNode,
  enumDecl: RustArchitectureDeclaration,
  filePath: string,
  members: RustArchitectureMember[],
): void => {
  forEachMemberEntry(body, enumDecl.inCfgTest, (child, doc, inCfgTest) => {
    if (child.type !== "enum_variant") return;
    const name = ownName(child);
    if (name === undefined) return;
    const span = spanOf(child, filePath);
    const qualifiedName = `${enumDecl.qualifiedName}.${name}`;
    const identity = declarationIdentity(qualifiedName, span.line, span.column);
    const variantBody = child.childForFieldName("body");
    const variantKind: RustVariantKind =
      variantBody === null ? "unit" : variantBody.type === "ordered_field_declaration_list" ? "tuple" : "struct";
    const valueNode = child.childForFieldName("value");
    const discriminant = valueNode === null ? undefined : normalizeFragment(valueNode.text);
    members.push({
      ...span, ...doc, ...(discriminant === undefined ? {} : { discriminant }),
      identity, inCfgTest, kind: "variant", name,
      parentIdentity: enumDecl.identity, parentQualifiedName: enumDecl.qualifiedName, qualifiedName, variantKind,
    });
    if (variantBody !== null && variantBody.type === "field_declaration_list") {
      collectStructFields(variantBody, identity, qualifiedName, inCfgTest, filePath, members);
    }
  });
};

/** Collects non-fn/trait/mod item declarations plus struct/union/enum members and const/static initializers. */
export const collectItemDeclaration = (
  node: RustSyntaxNode,
  frame: Frame,
  doc: DocInfo,
  inCfgTest: boolean,
  filePath: string,
  anchor: RustSyntaxNode | undefined,
  options: RustArchitectureOptions | undefined,
  declarations: RustArchitectureDeclaration[],
  members: RustArchitectureMember[],
  sites: RustArchitectureSite[],
  limits: RustArchitectureLimit[],
): RustArchitectureDeclaration | undefined => {
  const kind = ITEM_DECLARATION_KINDS[node.type];
  if (kind === undefined) return undefined;
  if ((kind === "const" || kind === "static") && node.hasError) {
    limits.push(familyLimit(`Recovered Rust ${kind} in ${filePath} may omit initializer facts.`, ["declaration", "site:initializer", "rust:architecture"]));
  }
  const name = ownName(node);
  if (name === undefined) return undefined;
  const span = spanOf(node, filePath, options?.attributeAnchoredSpans ? anchor : undefined);
  const qualifiedName = [...frame.scopePath, name].join(".");
  const identityLine = node.startPosition.row + 1;
  const identityColumn = node.startPosition.column + 1;
  const identity = declarationIdentity(qualifiedName, identityLine, identityColumn);
  const visibility = visibilityOf(node);
  const baseDecl: RustArchitectureDeclaration = {
    ...span, ...doc, exported: !frame.inImpl && visibility === "pub", identity, identityColumn, identityLine, inCfgTest, kind,
    modulePath: frame.modulePath.join("::"), name,
    ...(frame.modulePathKnown === false ? { modulePathKnown: false } : {}),
    ...(frame.ownerIdentity === undefined ? {} : { parentIdentity: frame.ownerIdentity }),
    ...(frame.owner === undefined ? {} : { parentQualifiedName: frame.owner }),
    qualifiedName, visibility,
  };
  if (kind === "const" || kind === "static") {
    const typeNode = node.childForFieldName("type");
    const valueNode = node.childForFieldName("value");
    const init = valueNode === null ? undefined : classifyExpr(valueNode);
    const decl: RustArchitectureDeclaration = {
      ...baseDecl, hasInitializer: valueNode !== null,
      ...(init === undefined ? {} : {
        initializerKind: init.initializerKind,
        ...(init.initializerType === undefined ? {} : { initializerType: init.initializerType }),
        ...(init.valuePath === undefined ? {} : { valuePath: init.valuePath }),
      }),
      ...(typeNode === null ? {} : { typeText: normalizeFragment(typeNode.text) }),
    };
    declarations.push(decl);
    if (init?.containerNode !== undefined) collectInitializerTree(init.containerNode, undefined, decl, frame, filePath, sites);
    return decl;
  }
  declarations.push(baseDecl);
  const body = node.childForFieldName("body");
  if ((kind === "struct" || kind === "union") && body !== null) {
    collectStructFields(body, identity, qualifiedName, inCfgTest, filePath, members);
  } else if (kind === "enum" && body !== null) {
    collectEnumVariants(body, baseDecl, filePath, members);
  }
  return baseDecl;
};
