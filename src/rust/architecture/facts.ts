/** Purpose: Collect Rust architecture facts from one captured source tree. */
import type { QueryContext } from "../../querying";

import { withParsedRust, type RustParser, type RustSyntaxNode } from "../syntax";

import { attrContent, attrPath, attrStringValue, collectDocInfo, isOuterDocNode, isPositiveCfgTest, mergeDocInfo, parseAttributes, type DocInfo } from "./attributes";
import { collectCallSite } from "./calls";
import { collectItemDeclaration } from "./items";
import { computeModuleMetrics } from "./module-metrics";
import { rustFunctionSignature } from "./signatures";
import { allFamilies, declarationIdentity, familyLimit, hasUnsafeModifier, isNamedFunction, ownName, sameNode, spanOf, visibilityOf, type Frame, type RustArchitectureDeclaration, type RustArchitectureFileFacts, type RustArchitectureLimit, type RustArchitectureMember, type RustArchitectureOptions, type RustArchitectureSite } from "./support";
import { childInTypeSubtree, collectHostTypePaths, collectTypeParams } from "./type-paths";
export type { RustArchitectureDeclaration, RustArchitectureDeclarationKind, RustArchitectureFileFacts, RustArchitectureLimit, RustArchitectureMember, RustArchitectureOptions, RustArchitectureSite, RustArchitectureSpan, RustInitializerKind, RustLintAttributeKind, RustModuleMetrics, RustTypeContext, RustVariantKind, RustVisibility } from "./support";

interface ItemInfo {
  readonly outer: readonly RustSyntaxNode[];
  readonly anchor?: RustSyntaxNode;
  readonly doc: DocInfo;
  readonly cfgTest: boolean;
}

const EMPTY_DOC: DocInfo = { hasDoc: false };
const TYPE_PARAM_OWNERS = new Set([
  "function_item", "function_signature_item", "struct_item", "enum_item",
  "union_item", "type_item", "impl_item", "trait_item",
]);

const itemInfo = (parent: RustSyntaxNode): { readonly items: Map<RustSyntaxNode, ItemInfo>; readonly inner: readonly RustSyntaxNode[] } => {
  const items = new Map<RustSyntaxNode, ItemInfo>();
  const inner: RustSyntaxNode[] = [];
  let inherited = false;
  let pending: RustSyntaxNode[] = [];
  let pendingDocs: RustSyntaxNode[] = [];
  for (const node of parent.namedChildren) {
    if (node.type === "inner_attribute_item") { inner.push(node); inherited ||= isPositiveCfgTest(attrContent(node)); }
    else if (node.type === "attribute_item") pending.push(node);
    else if (node.type === "line_comment" || node.type === "block_comment") {
      if (isOuterDocNode(node)) pendingDocs.push(node);
    } else {
      const anchor = [...pending, ...pendingDocs]
        .sort((left, right) => left.startPosition.row - right.startPosition.row || left.startPosition.column - right.startPosition.column)[0];
      items.set(node, {
        cfgTest: inherited || pending.some((attribute) => isPositiveCfgTest(attrContent(attribute))),
        doc: collectDocInfo([...pending, ...pendingDocs], "outer"),
        outer: pending,
        ...(anchor === undefined ? {} : { anchor }),
      });
      pending = [];
      pendingDocs = [];
    }
  }
  return { inner, items };
};

const implHeader = (node: RustSyntaxNode): string | undefined => {
  const brace = node.text.indexOf("{");
  const raw = (brace < 0 ? node.text : node.text.slice(0, brace)).replace(/^\s*impl\s*/u, "").replace(/\s+/gu, " ").trim();
  return raw === "" ? undefined : raw;
};

/** Collects one fact bundle per selected captured Rust file; it does not read the host filesystem. */
export const collectRustArchitectureFacts = (
  parser: RustParser,
  context: QueryContext,
  options?: RustArchitectureOptions,
): readonly RustArchitectureFileFacts[] =>
  context.sourceModules.map(({ filePath }) => {
    const source = context.files.text(filePath);
    if (source === undefined) return { declarations: [], filePath, limits: [familyLimit(`Rust source ${filePath} was not captured.`)], members: [], sites: [] };
    const lineStarts = [0];
    for (let index = 0; index < source.length; index += 1) if (source[index] === "\n") lineStarts.push(index + 1);
    const sourceOffset = ({ row, column }: { readonly row: number; readonly column: number }): number => lineStarts[row]! + column;
    const limits: RustArchitectureLimit[] = [];
    const declarations: RustArchitectureDeclaration[] = [];
    const members: RustArchitectureMember[] = [];
    const sites: RustArchitectureSite[] = [];
    try {
      return withParsedRust(parser, context, filePath, (root) => {
        if (root.hasError) limits.push(familyLimit(`Rust syntax recovery in ${filePath} may hide architectural facts.`));
        const module = computeModuleMetrics(root, source, options);

        const visit = (node: RustSyntaxNode, frame: Frame, outer: readonly RustSyntaxNode[] = [], doc: DocInfo = EMPTY_DOC,
          parent?: RustSyntaxNode, grandparent?: RustSyntaxNode, siteAnchor?: RustSyntaxNode, inTypeSubtree = false,
          itemAnchor?: RustSyntaxNode): void => {
          if (["attribute_item", "inner_attribute_item", "line_comment", "block_comment", "token_tree"].includes(node.type)) return;
          const info = itemInfo(node);
          const innerCfgTest = info.inner.some((attribute) => isPositiveCfgTest(attrContent(attribute)));
          parseAttributes(info.inner, filePath, frame.owner, frame.ownerIdentity, frame.inCfgTest || innerCfgTest, sites, limits);

          const itemTest = outer.some((attribute) => isPositiveCfgTest(attrContent(attribute)));
          const resetParams = node.type === "mod_item" || (node.type === "function_item" && frame.functionName !== undefined);
          const nextParams = resetParams ? new Set<string>() : new Set(frame.typeParams);
          if (TYPE_PARAM_OWNERS.has(node.type)) for (const param of collectTypeParams(node)) nextParams.add(param);
          let current: Frame = { ...frame, inCfgTest: frame.inCfgTest || itemTest || innerCfgTest, typeParams: nextParams };
          let currentOwner = frame.owner;
          let currentOwnerIdentity = frame.ownerIdentity;
          let currentScope = frame.scopePath;
          let currentModulePath = frame.modulePath;

          if (node.type === "mod_item") {
            const moduleName = ownName(node);
            const body = node.childForFieldName("body");
            if (moduleName !== undefined) {
              const modPath = [...frame.modulePath, moduleName];
              const modScope = [...frame.scopePath, moduleName];
              const modOwner = modScope.join(".");
              const identityLine = node.startPosition.row + 1;
              const identityColumn = node.startPosition.column + 1;
              const modIdentity = declarationIdentity(modOwner, identityLine, identityColumn);
              const visibility = visibilityOf(node);
              const modDoc = body === null ? doc : mergeDocInfo(doc, collectDocInfo(body.namedChildren, "inner"));
              declarations.push({ ...spanOf(node, filePath, options?.attributeAnchoredSpans ? itemAnchor : undefined), ...modDoc,
                exported: !frame.inImpl && visibility === "pub", identity: modIdentity, identityColumn, identityLine,
                inCfgTest: current.inCfgTest, inline: body !== null, kind: "module", modulePath: modPath.join("::"),
                ...(frame.modulePathKnown === false || frame.inBlock === true ? { modulePathKnown: false } : {}), name: moduleName,
                ...(frame.owner === undefined ? {} : { parentQualifiedName: frame.owner }),
                ...(frame.ownerIdentity === undefined ? {} : { parentIdentity: frame.ownerIdentity }),
                qualifiedName: modOwner, visibility });
              if (body !== null) {
                currentModulePath = modPath; currentScope = modScope;
                currentOwner = modOwner; currentOwnerIdentity = modIdentity;
                current = { ...current, modulePathKnown: frame.modulePathKnown !== false && frame.inBlock !== true };
              }
            }
          } else if (isNamedFunction(node)) {
            const name = ownName(node);
            if (name !== undefined) {
              const qualifiedName = [...currentScope, name].join(".");
              const identityLine = node.startPosition.row + 1;
              const identityColumn = node.startPosition.column + 1;
              const identity = declarationIdentity(qualifiedName, identityLine, identityColumn);
              const signature = rustFunctionSignature(node);
              const visibility = visibilityOf(node);
              declarations.push({ ...spanOf(node, filePath, options?.attributeAnchoredSpans ? itemAnchor : undefined), ...doc,
                exported: !frame.inImpl && visibility === "pub", identity, identityColumn, identityLine, inCfgTest: current.inCfgTest,
                kind: "function", modulePath: currentModulePath.join("::"),
                ...(current.modulePathKnown === false ? { modulePathKnown: false } : {}), name,
                ...(currentOwner === undefined ? {} : { parentQualifiedName: currentOwner }),
                ...(currentOwnerIdentity === undefined ? {} : { parentIdentity: currentOwnerIdentity }), qualifiedName,
                ...(signature === undefined ? {} : { signature }), visibility });
              currentOwner = qualifiedName; currentOwnerIdentity = identity; currentScope = [...currentScope, name];
              current = { ...current, functionName: name, inLoop: false, owner: qualifiedName, ownerIdentity: identity, scopePath: currentScope };
            }
          } else if (node.type === "impl_item" || node.type === "trait_item") {
            const isImpl = node.type === "impl_item";
            const name = isImpl ? implHeader(node) : ownName(node);
            if (name !== undefined) {
              const declName = isImpl ? `impl ${name}` : name;
              currentScope = [...currentScope, declName];
              const qualifiedName = currentScope.join(".");
              currentOwner = qualifiedName;
              const identityLine = node.startPosition.row + 1;
              const identityColumn = node.startPosition.column + 1;
              currentOwnerIdentity = declarationIdentity(qualifiedName, identityLine, identityColumn);
              const visibility = isImpl ? "private" : visibilityOf(node);
              declarations.push({ ...spanOf(node, filePath, options?.attributeAnchoredSpans ? itemAnchor : undefined), ...doc,
                exported: !isImpl && !frame.inImpl && visibility === "pub", identity: currentOwnerIdentity, identityColumn, identityLine,
                inCfgTest: current.inCfgTest, kind: isImpl ? "impl" : "trait",
                modulePath: currentModulePath.join("::"), ...(current.modulePathKnown === false ? { modulePathKnown: false } : {}), name: declName,
                ...(frame.owner === undefined ? {} : { parentQualifiedName: frame.owner }),
                ...(frame.ownerIdentity === undefined ? {} : { parentIdentity: frame.ownerIdentity }),
                qualifiedName, visibility });
              current = { ...current, inImpl: isImpl, memberContext: true, owner: currentOwner, ownerIdentity: currentOwnerIdentity, scopePath: currentScope };
            }
          } else {
            const itemDecl = collectItemDeclaration(node, current, doc, current.inCfgTest, filePath, itemAnchor, options,
              declarations, members, sites, limits);
            if (itemDecl !== undefined) {
              currentOwner = itemDecl.qualifiedName; currentOwnerIdentity = itemDecl.identity;
              currentScope = [...currentScope, itemDecl.name];
              current = { ...current, owner: currentOwner, ownerIdentity: currentOwnerIdentity, scopePath: currentScope };
            }
          }

          const inCfgTest = current.inCfgTest;
          parseAttributes(outer, filePath, currentOwner, currentOwnerIdentity, inCfgTest, sites, limits);
          if (!inTypeSubtree) collectHostTypePaths(node, current, filePath, sites);

          if (node.type === "function_item" && !frame.memberContext && frame.functionName === undefined &&
            outer.some((attribute) => attrPath(attrContent(attribute)) === "ignore") &&
            (inCfgTest || outer.some((attribute) => { const path = attrPath(attrContent(attribute)); return path === "test" || path.endsWith("::test"); }))) {
            const ignored = outer.find((attribute) => attrPath(attrContent(attribute)) === "ignore");
            const functionName = ownName(node);
            if (ignored !== undefined && functionName !== undefined) {
              const content = attrContent(ignored);
              const value = attrStringValue(ignored);
              sites.push({ ...spanOf(ignored, filePath), functionName, inCfgTest, kind: "ignored-test",
                ...(currentOwner === undefined ? {} : { ownerQualifiedName: currentOwner }),
                ...(currentOwnerIdentity === undefined ? {} : { ownerIdentity: currentOwnerIdentity }),
                ...(value === undefined ? {} : { reason: value }) });
              if (content.includes("=") && value === undefined) limits.push(familyLimit(`Unsupported ignored-test reason in ${filePath}.`, ["site:ignored-test"]));
            }
          }

          const unsafe = hasUnsafeModifier(node);
          if (unsafe !== undefined) {
            const unsafeKind = node.type === "unsafe_block" ? "block" : node.type === "impl_item" ? "impl" : node.type === "trait_item" ? "trait" : "fn";
            const identityStart = siteAnchor ?? outer[0] ?? node;
            const spanStart = options?.attributeAnchoredSpans ? itemAnchor ?? identityStart : identityStart;
            sites.push({ ...spanOf(node, filePath, spanStart), identityColumn: identityStart.startPosition.column + 1,
              identityLine: identityStart.startPosition.row + 1, inCfgTest, kind: "unsafe",
              ...(currentOwner === undefined ? {} : { ownerQualifiedName: currentOwner }),
              ...(currentOwnerIdentity === undefined ? {} : { ownerIdentity: currentOwnerIdentity }), unsafeKind });
          }

          collectCallSite(node, parent, grandparent, siteAnchor, outer, current, currentOwner, currentOwnerIdentity, filePath, source, sourceOffset, sites);

          if (node.hasError && node !== root) limits.push(familyLimit(`Recovered Rust subtree in ${filePath} may omit ${node.type} facts.`));
          const children = itemInfo(node);
          for (const child of node.namedChildren) {
            if (["attribute_item", "inner_attribute_item", "line_comment", "block_comment", "token_tree"].includes(child.type)) continue;
            let childLoop = current.inLoop;
            if (node.type === "function_item") childLoop = false;
            else if (node.type === "while_expression" || node.type === "loop_expression") childLoop = true;
            else if (node.type === "for_expression") {
              const body = node.childForFieldName("body");
              childLoop = (body !== null && sameNode(child, body)) || current.inLoop;
            }
            const item = children.items.get(child);
            const childFrame: Frame = { ...current, inCfgTest: current.inCfgTest || item?.cfgTest === true, inLoop: childLoop,
              ...(node.type === "block" ? { inBlock: true } : {}),
              ...(node.type === "impl_item" || node.type === "trait_item" ? { scopePath: currentScope } : {}),
              ...(node.type === "mod_item" ? { inImpl: false, memberContext: false, modulePath: currentModulePath, owner: currentOwner, ownerIdentity: currentOwnerIdentity, scopePath: currentScope } : {}),
            };
            const expressionStatementAnchor = node.type === "expression_statement" && sameNode(child, node.namedChildren[0] ?? child) ? outer[0] : undefined;
            visit(child, childFrame, item?.outer ?? [], item?.doc ?? EMPTY_DOC, node, parent, expressionStatementAnchor,
              childInTypeSubtree(node, child, inTypeSubtree), item?.anchor);
          }
        };

        visit(root, { inCfgTest: false, inLoop: false, memberContext: false, modulePath: [], modulePathKnown: true, scopePath: [], typeParams: new Set() });

        return { declarations, filePath, limits, members, module, sites };
      });
    } catch (error) {
      return { declarations, filePath, limits: [familyLimit(error instanceof Error ? error.message : String(error))], members, sites };
    }
  });

export const rustArchitectureFamilies = allFamilies;
