/** Purpose: Separate the checker-selected signature from proof of a unique declaration. */
import * as astNs from "typescript7/ast";
import type { Node, ObjectLiteralExpression } from "typescript7/ast";
import {
  isNumberLiteralType, isStringLiteralType, isUnionType, type NumberLiteralType, type StringLiteralType, type Type,
} from "typescript7/sync";
import type { DeclarationRef, SourceDeclarationKind } from "../source-tree-facts";
import type { QuerySession } from "../ts7-session";
import type { DeclRef } from "../typescript-evidence";
import type { Index } from "./declarations";
import { batch, paired, type Answers } from "./semantics";
import { literalKey, operandOf, type Site } from "./sites";

const {
  isAccessorDeclaration, isBlock, isCallExpression, isComputedPropertyName,
  isElementAccessExpression, isFunctionDeclaration, isFunctionLikeDeclaration,
  isFunctionTypeNode, isIdentifier, isInterfaceDeclaration, isMethodDeclaration,
  isMethodSignatureDeclaration, isNumericLiteral, isObjectLiteralExpression,
  isPropertyAssignment, isPropertyDeclaration, isPropertySignatureDeclaration,
  isReturnStatement, isShorthandPropertyAssignment, isSpreadAssignment,
  isStringLiteralLikeNode, isVariableDeclaration,
} = astNs;

interface Origin {
  readonly selected?: Node;
  readonly target?: Node;
  readonly candidates?: readonly Node[];
  readonly reason?: string;
}

export interface DynamicKey {
  readonly names?: ReadonlySet<string>;
}

const keyLiteral = (type: Type): type is StringLiteralType | NumberLiteralType =>
  isStringLiteralType(type) || isNumberLiteralType(type);

export function dynamicCalls(session: QuerySession, sites: readonly Site[]) {
  const keys = new Map<Site, Node>();
  for (const site of sites) {
    if (site.kind !== "call" && site.kind !== "construct") continue;
    if (isElementAccessExpression(site.operand) && !literalKey(site.operand)) {
      keys.set(site, site.operand.argumentExpression);
    }
  }
  const types = session.types([...keys.values()]);
  const unions = [...new Set(types.filter(isUnionType))];
  const branches = paired(unions, batch(session, unions, (type) => type.getTypes.gen()));
  const dynamic = new Map<Site, DynamicKey>();
  for (const [i, site] of [...keys.keys()].entries()) {
    const type = types[i]!;
    if (keyLiteral(type)) continue;
    const parts = isUnionType(type) && branches.get(type);
    dynamic.set(site, parts && parts.every(keyLiteral) ? { names: new Set(parts.map((part) => String(part.value))) } : {});
  }
  return dynamic;
}

// Follow checked value bindings, including imported names and shorthand properties.
// The source of each candidate must be recoverable even if the initializer has a wider annotation.
function initializerOf(input: Node, answers: Answers): Node | undefined {
  const seen = new Set<Node>();
  let node: Node = operandOf(input);
  while (!seen.has(node)) {
    seen.add(node);
    if (isFunctionLikeDeclaration(node) || isObjectLiteralExpression(node) || isCallExpression(node)) return node;
    if (isVariableDeclaration(node) || isPropertyAssignment(node) || isPropertyDeclaration(node)) {
      if (!node.initializer) return undefined;
      node = operandOf(node.initializer);
      continue;
    }
    const symbol = answers.symbols.get(node);
    const value = symbol && answers.value(answers.aliases.get(symbol));
    if (!value) return undefined;
    node = value;
  }
  return undefined;
}

function libraryInput(call: Node | undefined, method: "fromEntries" | "entries" | "flatMap", answers: Answers) {
  if (!call || !isCallExpression(call)) return undefined;
  const signature = answers.selected.get(call);
  if (!signature || !isMethodSignatureDeclaration(signature) || !isIdentifier(signature.name) ||
    signature.name.text !== method || !isInterfaceDeclaration(signature.parent) ||
    !answers.isLibrary(signature.getSourceFile())) return undefined;
  const owner = signature.parent.name.text;
  if (method === "flatMap" ? owner !== "Array" && owner !== "ReadonlyArray" : owner !== "ObjectConstructor") return undefined;
  return call.arguments[0];
}

function mapperResult(callback: Node | undefined) {
  if (!callback || !isFunctionLikeDeclaration(callback) || !callback.body) return undefined;
  const body = callback.body;
  if (!isBlock(body)) return body;
  const [statement] = body.statements;
  return body.statements.length === 1 && statement && isReturnStatement(statement) ? statement.expression : undefined;
}

// Object.fromEntries can erase individual function identities when several
// dictionaries have structurally compatible values. The mapper's property
// access still carries the checked roots for each contributing dictionary.
function registryEntries(operand: Node, answers: Answers, key: DynamicKey): Node[] {
  if (!isElementAccessExpression(operand)) return [];
  const registry = initializerOf(operand.expression, answers);
  if (registry && isObjectLiteralExpression(registry)) return literalEntries(registry, answers, key);
  const rows = libraryInput(registry, "fromEntries", answers);
  if (!rows) return [];
  let pairs = initializerOf(rows, answers);
  const mapper = libraryInput(pairs, "flatMap", answers);
  if (mapper) {
    const result = mapperResult(initializerOf(mapper, answers));
    if (!result) return [];
    pairs = initializerOf(result, answers);
  }
  const input = libraryInput(pairs, "entries", answers);
  if (!input) return [];
  const source = operandOf(input);
  const raw = answers.symbols.get(source);
  const symbol = raw && answers.aliases.get(raw);
  const candidates = [source];
  if (symbol) {
    candidates.push(...answers.declarations(symbol));
    for (const root of answers.roots.get(symbol) ?? []) candidates.push(...answers.declarations(root));
  }
  const dictionaries = new Set<ObjectLiteralExpression>();
  for (const candidate of candidates) {
    const value = initializerOf(candidate, answers);
    if (value && isObjectLiteralExpression(value)) dictionaries.add(value);
  }
  return [...dictionaries].flatMap((object) => literalEntries(object, answers, key));
}

function literalEntries(object: ObjectLiteralExpression, answers: Answers, key: DynamicKey): Node[] {
  const pending = [...object.properties];
  const seen = new Set<Node>([object]);
  const assigned = new Set<string>();
  const nodes: Node[] = [];
  // Read right to left so a later explicit key overrides an earlier spread.
  while (pending.length) {
    const property = pending.pop()!;
    if (isSpreadAssignment(property)) {
      const spread = initializerOf(property.expression, answers);
      if (spread && isObjectLiteralExpression(spread) && !seen.has(spread)) {
        seen.add(spread);
        for (const field of spread.properties) pending.push(field);
      }
      continue;
    }
    const name = isComputedPropertyName(property.name) ? operandOf(property.name.expression) : property.name;
    if ((!isComputedPropertyName(property.name) && isIdentifier(name)) ||
      isStringLiteralLikeNode(name) || isNumericLiteral(name)) {
      if (assigned.has(name.text) || (key.names && !key.names.has(name.text))) continue;
      assigned.add(name.text);
    }
    const entry = initializerOf(property, answers);
    if (entry && isFunctionLikeDeclaration(entry) && !isAccessorDeclaration(entry)) nodes.push(entry);
  }
  return nodes;
}

const hasBody = (node: Node) => isFunctionLikeDeclaration(node) && Boolean(node.body);

function signatureIdentity(node: Node, index: Index) {
  // Coalesce overload signatures on one named declaration while retaining anonymous occurrences.
  const ref = index.declarationAt(node);
  return ref && !hasBody(node) &&
    (isFunctionDeclaration(node) || isMethodDeclaration(node) || isMethodSignatureDeclaration(node))
    ? `${ref.file}\0${ref.kind}\0${ref.qualifiedName}` : node;
}

export function originFor(site: Site, answers: Answers, index: Index, dynamic: DynamicKey | undefined): Origin {
  const symbol = answers.targets.get(site);
  const selected = answers.selected.get(site.node);
  const declarations = answers.declarations(symbol);
  const roots = symbol ? answers.roots.get(symbol) ?? [] : [];
  const inherited = roots.flatMap((root) => answers.declarations(root));
  const origins = new Set([...declarations, ...inherited]);
  const value = answers.value(symbol);
  if (value) origins.add(value);
  const alternatives = answers.alternatives.get(site) ?? [];
  const mixed = new Set(alternatives.map((node) => signatureIdentity(node, index))).size > 1;
  const many = roots.length > 1 && origins.size > 1;
  const literal = [...origins].some((node) => isPropertyAssignment(node) || isShorthandPropertyAssignment(node));
  const incomplete = answers.incomplete.has(site);
  const ambiguous = incomplete || dynamic || many || mixed || (literal && origins.size > 1);
  const target = declarations.find(hasBody) ?? value ?? selected ?? declarations[0] ?? inherited[0];
  if (ambiguous) {
    const candidates = new Set([...origins, ...alternatives]);
    if (selected) candidates.add(selected);
    if (dynamic) for (const node of registryEntries(site.operand, answers, dynamic)) candidates.add(node);
    return {
      selected, candidates: [...candidates],
      reason: incomplete ? "A declaration is unavailable, so a unique implementation cannot be established." :
        dynamic ? "The computed key does not identify a unique implementation." :
        "Multiple declaration origins are possible at this site.",
    };
  }
  // A call can borrow another property's signature through an indexed access type.
  // The operand's symbol must independently identify that same member.
  if (site.kind === "call" && target && isFunctionTypeNode(target) &&
    isPropertySignatureDeclaration(target.parent) && target.parent.type === target) {
    if (origins.size === 1 && origins.has(target.parent)) return { selected, target: target.parent };
    return { selected, target, reason: "The selected signature does not establish a unique property declaration." };
  }
  if (target && !index.declarationAt(target) && literal) {
    return { selected, target, candidates: [...origins], reason: "The object literal property has no named declaration." };
  }
  return { selected, target };
}

export interface SiteResolution {
  readonly index: Index;
  readonly answers: Answers;
  readonly sitesByNode: ReadonlyMap<Node, Site>;
  readonly dynamic: ReadonlyMap<Site, DynamicKey>;
}

export const sourceKindOf = (kind: DeclRef["kind"]): SourceDeclarationKind =>
  kind === "method" || kind === "constructor" || kind === "property" ? "member" : kind;

export const toDeclarationRef = ({ file, name, kind, qualifiedName }: DeclRef): DeclarationRef => ({
  filePath: file, kind: sourceKindOf(kind), name, ...(qualifiedName === name ? {} : { qualifiedName }),
});

export const createSiteResolution = (
  index: Index, sites: readonly Site[], answers: Answers, dynamic: ReadonlyMap<Site, DynamicKey>,
): SiteResolution => ({
  index, answers, sitesByNode: new Map(sites.map((site) => [site.node, site])), dynamic,
});

export function resolvedTarget(node: Node, { index, answers, sitesByNode, dynamic }: SiteResolution): Node | undefined {
  const site = sitesByNode.get(node);
  if (!site) return undefined;
  const origin = originFor(site, answers, index, dynamic.get(site));
  return origin.reason ? undefined : origin.target;
}
