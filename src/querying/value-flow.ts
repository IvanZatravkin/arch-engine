/** Purpose: Trace configured call-result members through local values to syntax consumers. */
import * as ast from "typescript7/ast";

import { defineFactKey, isRuntimeModule, requireQuerySession, type FactQuery, type QueryContext } from "./index";
import { legacyPosition } from "./legacy-position";
import type { QuerySession } from "./ts7-session";
import { isChecked, selectedSource } from "./ts7-session-syntax";
import {
  comesFromPackageExport,
  identitiesOf,
  primeSymbols,
  projectPath,
  type PackageExportSelector,
  type SymbolIdentity,
} from "./ts7-symbols";
import {
  collectSourceNodes,
  createValueBindings,
  objectProperties,
  propagateValueBindings,
  propertyName,
  valueOrigins,
  type MutableMemberOrigins,
} from "./value-flow-bindings";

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
  source: ast.SourceFile,
  session: QuerySession,
  context: QueryContext,
  config: ValueFlowQueryConfig,
): CallResultFlowFact[] => {
  const { calls: callNodes, elements, identifiers, properties, shorthands, variables } =
    collectSourceNodes(source);
  if (callNodes.length === 0) return [];
  primeSymbols(session, callNodes.map(({ expression }) => expression));
  const filePath = projectPath(source, context.rootDirectory, session);
  const facts = new Map<string, CallResultFlowFact & { consumptions: ValueConsumptionFact[] }>();
  const calls = new Map<number, MutableMemberOrigins>();
  for (const call of callNodes)
    config.calls.forEach((selector, selectorIndex) => {
      if (!comesFromPackageExport(session, call.expression, selector.origin)) return;
      const start = call.getStart(source);
      const members = calls.get(start) ?? new Map<string, Set<string>>();
      for (const member of selector.members) {
        const key = `${String(start)}:${String(selectorIndex)}:${member}`;
        facts.set(key, {
          call: { filePath, line: legacyPosition(call).line },
          consumptions: [],
          member,
          origin: selector.origin,
        });
        const origins = members.get(member) ?? new Set<string>();
        origins.add(key);
        members.set(member, origins);
      }
      calls.set(start, members);
    });
  if (calls.size === 0) return [];
  const bindings = createValueBindings(session, source, identifiers, shorthands);
  propagateValueBindings(variables, bindings, calls);
  for (const property of properties) {
    const expression = ast.isShorthandPropertyAssignment(property)
      ? property.name
      : property.initializer;
    addConsumption(facts, valueOrigins(expression, bindings, calls), {
      filePath,
      kind: "object-property",
      line: legacyPosition(property).line,
      name: propertyName(property),
      target: [],
    });
  }
  elements.sort((left, right) => left.getStart(source) - right.getStart(source));
  if (elements.length > 0) primeSymbols(session, elements.map(({ tagName }) => tagName));
  for (const element of elements) {
    const target = identitiesOf(session, element.tagName, context.rootDirectory);
    for (const attribute of element.attributes.properties) {
      const initializer = ast.isJsxAttribute(attribute) ? attribute.initializer : undefined;
      const expression = ast.isJsxSpreadAttribute(attribute)
        ? attribute.expression
        : initializer && ast.isJsxExpression(initializer)
          ? initializer.expression
          : undefined;
      const props = expression === undefined
        ? []
        : objectProperties(expression, bindings, calls);
      if (ast.isJsxSpreadAttribute(attribute)) {
        for (const property of props)
          addConsumption(facts, property.origins, {
            filePath, kind: "jsx-attribute", line: legacyPosition(attribute).line, name: property.name, target,
          });
        continue;
      }
      if (!ast.isJsxAttribute(attribute)) continue;
      const name = attribute.name.getText();
      addConsumption(facts, valueOrigins(expression, bindings, calls), {
        filePath, kind: "jsx-attribute", line: legacyPosition(attribute).line, name, target,
      });
      if (config.styleAttributes?.includes(name) === true)
        for (const property of props)
          addConsumption(facts, property.origins, {
            filePath, kind: "style-property", line: legacyPosition(attribute).line, name: property.name, target,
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
      const session = requireQuerySession(context);
      const production = new Set(context.sourceModules
        .filter(({ kind }) => isRuntimeModule(kind)).map(({ filePath }) => filePath));
      return [...production].flatMap((filePath) => {
        if (!/\.[cm]?[jt]sx?$/iu.test(filePath)) return [];
        const source = selectedSource(session, filePath);
        if (!isChecked(session, source)) return [];
        return collectSourceFlows(source, session, context, config);
      });
    },
  };
};

export { createValueFlowQuery };
export type { CallResultFlowFact, CallResultSelector, ValueConsumptionFact, ValueFlowQueryConfig };
