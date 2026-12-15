/** Purpose: Trace configured call-result members through local values to syntax consumers. */
import { Node as MorphNode, SyntaxKind, type SourceFile } from "ts-morph";

import {
  comesFromPackageExport,
  identitiesOf,
  projectPath,
  type PackageExportSelector,
  type SymbolIdentity,
} from "./symbols";
import {
  objectProperties,
  propagateValueBindings,
  valueOrigins,
  type MutableMemberOrigins,
  type ValueBindings,
} from "./value-flow-bindings";

import { defineFactKey, isRuntimeModule, requireQueryProject, type FactQuery, type QueryContext } from "./index";

interface CallResultSelector {
  readonly members: readonly string[];
  readonly origin: PackageExportSelector;
}

interface ValueFlowQueryConfig {
  readonly calls: readonly CallResultSelector[];
  readonly id: string;
  readonly styleAttributes?: readonly string[];
}

interface ValueConsumptionFact {
  readonly filePath: string;
  readonly kind: "jsx-attribute" | "object-property" | "style-property";
  readonly line: number;
  readonly name: string;
  readonly target: readonly SymbolIdentity[];
}

interface CallResultFlowFact {
  readonly call: { readonly filePath: string; readonly line: number };
  readonly consumptions: readonly ValueConsumptionFact[];
  readonly member: string;
  readonly origin: PackageExportSelector;
}

const addConsumption = (
  facts: ReadonlyMap<string, { consumptions: ValueConsumptionFact[] }>,
  origins: Iterable<string>,
  consumption: ValueConsumptionFact,
): void => {
  for (const origin of origins) facts.get(origin)?.consumptions.push(consumption);
};

const collectSourceFlows = (
  source: SourceFile,
  context: QueryContext,
  config: ValueFlowQueryConfig,
): CallResultFlowFact[] => {
  const filePath = projectPath(source, context.rootDirectory);
  const facts = new Map<string, CallResultFlowFact & { consumptions: ValueConsumptionFact[] }>();
  const calls = new Map<number, MutableMemberOrigins>();
  for (const call of source.getDescendantsOfKind(SyntaxKind.CallExpression))
    config.calls.forEach((selector, selectorIndex) => {
      if (!comesFromPackageExport(call.getExpression(), selector.origin)) return;
      const members = calls.get(call.getStart()) ?? new Map<string, Set<string>>();
      for (const member of selector.members) {
        const key = `${String(call.getStart())}:${String(selectorIndex)}:${member}`;
        facts.set(key, {
          call: { filePath, line: call.getStartLineNumber() },
          consumptions: [],
          member,
          origin: selector.origin,
        });
        const origins = members.get(member) ?? new Set<string>();
        origins.add(key);
        members.set(member, origins);
      }
      calls.set(call.getStart(), members);
    });
  const bindings: ValueBindings = { objects: new Map(), values: new Map() };
  propagateValueBindings(source, bindings, calls);
  for (const property of source.getDescendantsOfKind(SyntaxKind.PropertyAssignment))
    addConsumption(facts, valueOrigins(property.getInitializer(), bindings, calls), {
      filePath,
      kind: "object-property",
      line: property.getStartLineNumber(),
      name: property.getName().replace(/^['"]|['"]$/gu, ""),
      target: [],
    });
  const elements = [
    ...source.getDescendantsOfKind(SyntaxKind.JsxOpeningElement),
    ...source.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement),
  ].sort((left, right) => left.getStart() - right.getStart());
  for (const element of elements) {
    const target = identitiesOf(element.getTagNameNode(), context.rootDirectory);
    for (const attribute of element.getAttributes()) {
      const initializer = MorphNode.isJsxAttribute(attribute)
        ? attribute.getInitializer()
        : undefined;
      const expression = MorphNode.isJsxSpreadAttribute(attribute)
        ? attribute.getExpression()
        : MorphNode.isJsxExpression(initializer)
          ? initializer.getExpression()
          : undefined;
      const properties = expression === undefined
        ? []
        : objectProperties(expression, bindings, calls);
      if (MorphNode.isJsxSpreadAttribute(attribute)) {
        for (const property of properties)
          addConsumption(facts, property.origins, {
            filePath, kind: "jsx-attribute", line: attribute.getStartLineNumber(), name: property.name, target,
          });
        continue;
      }
      if (!MorphNode.isJsxAttribute(attribute)) continue;
      const name = attribute.getNameNode().getText();
      addConsumption(facts, valueOrigins(expression, bindings, calls), {
        filePath, kind: "jsx-attribute", line: attribute.getStartLineNumber(), name, target,
      });
      if (config.styleAttributes?.includes(name) === true)
        for (const property of properties)
          addConsumption(facts, property.origins, {
            filePath, kind: "style-property", line: attribute.getStartLineNumber(), name: property.name, target,
          });
    }
  }
  return [...facts.values()].map((fact) => ({ ...fact, consumptions: [...new Map(
    fact.consumptions.map((item) => [JSON.stringify(item), item]),
  ).values()] }));
};

const createValueFlowQuery = (config: ValueFlowQueryConfig): FactQuery<CallResultFlowFact> => {
  if (config.id.trim().length === 0 || config.calls.length === 0)
    throw new Error("Value-flow query must declare an id and call selectors.");
  if (config.calls.some(({ members, origin }) =>
    members.length === 0 || members.some((member) => member.trim().length === 0) ||
    origin.packageName.trim().length === 0 || origin.exportName.trim().length === 0))
    throw new Error("Value-flow call selectors must declare package, export, and member names.");
  if (config.styleAttributes?.some((name) => name.trim().length === 0) === true)
    throw new Error("Value-flow style attribute names must be non-empty.");
  const key = defineFactKey<CallResultFlowFact>(config.id);
  return {
    key,
    collect: (context) => {
      const production = new Set(context.sourceModules
        .filter(({ kind }) => isRuntimeModule(kind)).map(({ filePath }) => filePath));
      return requireQueryProject(context).getSourceFiles().flatMap((source) =>
        production.has(projectPath(source, context.rootDirectory))
          ? collectSourceFlows(source, context, config)
          : []);
    },
  };
};

export { createValueFlowQuery };
export type { CallResultFlowFact, CallResultSelector, ValueConsumptionFact, ValueFlowQueryConfig };
