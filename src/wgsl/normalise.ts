/** Purpose: Turn authored WGSL syntax and labelled Naga IR into engine entities and relationships. */
import { idOf, siteIdOf, type Entity, type Limit, type Location, type Relation } from "../engine/schema";
import type { ProviderOutput } from "../engine/store";

import type { WgslFacts, WgslFileFact, WgslFunctionFact } from "./facts";
import { helperEquivalenceProblem, wgslIrDeclarationAttrs } from "./ir-attrs";
import { isWgslBuiltin, isWgslConstructor } from "./call-kinds";

const functionLocation = (fact: WgslFunctionFact): Location | undefined => fact.start === undefined || fact.end === undefined
  || fact.end.line < fact.start.line || (fact.end.line === fact.start.line && fact.end.column <= fact.start.column)
  ? undefined
  : {
    column: fact.start.column, endColumn: fact.end.column, endLine: fact.end.line,
    file: fact.filePath, line: fact.start.line,
  };

const syntaxCanonicalFamily = "wgsl:canonical";
const nagaIrFamilyBase = "wgsl:canonical:ir";
const nagaIrFamily = "wgsl:canonical:ir:30.0.2";
const helperEquivalenceFamily = "wgsl:canonical:ir:helper-equivalence:naga-30.0.2-v1";
const unavailableFamilies = ["module", "declaration", "site", "site:call", "site:import", "imports", "relation:calls", nagaIrFamilyBase, nagaIrFamily] as const;

export interface WgslNormaliseOptions {
  readonly weslRoot?: string;
}

export const normaliseWgsl = (facts: WgslFacts, universe: readonly string[], _options?: WgslNormaliseOptions): ProviderOutput => {
  const entities: Entity[] = [];
  const relations: Relation[] = [];
  const limits: Limit[] = [];
  const limitFamilies = new Map<Limit, readonly string[]>();
  const captured = new Set(facts.files.map(({ filePath }) => filePath));

  const addLimit = (
    file: string, detail: string, families: readonly string[], kind: Limit["kind"] = "not-collected",
    line?: number, column?: number, targetFile?: string, relation?: Limit["relation"], message?: string,
  ): void => {
    const limit: Limit = {
      detail, kind, ...(message === undefined ? {} : { message }),
      location: { file, ...(line === undefined ? {} : { line }), ...(column === undefined ? {} : { column }) },
      provider: "wgsl", ...(relation === undefined ? {} : { relation }), ...(targetFile === undefined ? {} : { targetFile }),
    };
    limits.push(limit);
    limitFamilies.set(limit, families);
  };

  const emitWeslImports = (file: WgslFileFact, module: Entity): void => {
    if (file.imports === undefined) {
      addLimit(file.filePath, "WGSL imports were not collected", ["site:import", "imports"]);
      return;
    }
    for (const limit of file.weslLimits ?? []) {
      addLimit(limit.filePath, limit.detail, limit.families, limit.kind, limit.line, limit.column, limit.targetFile,
        limit.kind === "uncaptured" && limit.targetFile !== undefined ? "imports" : undefined);
    }
    const seenSites = new Set<string>();
    for (const imp of file.imports) {
      const location: Location = { column: imp.column, endColumn: imp.endColumn, endLine: imp.endLine, file: file.filePath, line: imp.line };
      const siteId = siteIdOf("wgsl", "import", file.filePath, location.line, location.column, location.endLine, location.endColumn);
      if (seenSites.has(siteId)) continue;
      seenSites.add(siteId);
      entities.push({
        attrs: {
          importKind: "import", resolution: imp.resolution, resolved: imp.resolution === "local",
          specifier: imp.specifier, targetPath: imp.targetPath,
          ...(imp.targetFile === undefined ? {} : { targetFile: imp.targetFile }),
        },
        certainty: "syntax", id: siteId, kind: "site", location, provider: "wgsl", subkind: "import", text: imp.targetPath,
      });
      relations.push({ certainty: "syntax", from: module.id, kind: "contains", location, provider: "wgsl", resolved: true, to: siteId });
      if (imp.resolution === "local" && imp.targetFile !== undefined && imp.targetFile !== file.filePath) {
        relations.push({
          attrs: { importKind: "import", specifier: imp.specifier, targetFile: imp.targetFile, targetPath: imp.targetPath, typeOnly: false },
          certainty: "syntax", from: module.id, kind: "imports", location, provider: "wgsl", resolved: true, site: siteId,
          ...(captured.has(imp.targetFile) ? { to: idOf("wgsl", "module", imp.targetFile, "module", 1, 1) } : { toText: imp.targetFile }),
        });
      }
    }
  };

  const helpersOf = (file: WgslFileFact) => (file.irOnly?.functions ?? file.functions)
    .filter((fn) => fn.stage == null && (fn.canonicalForm !== undefined || file.helperEquivalenceVersion !== undefined));
  const helperCollected = facts.files.some((file) =>
    file.helperEquivalenceVersion !== undefined || file.irOnly?.weslCompiled || helpersOf(file).length > 0);
  for (const file of facts.files) {
    const helpers = helpersOf(file);
    if (helperCollected && !helpers.length && file.helperEquivalenceVersion === undefined && file.irOnly?.error === undefined &&
      file.irError === undefined && file.unavailable === undefined && file.error === undefined && file.gap === undefined) {
      addLimit(file.filePath, "Naga bridge did not provide helper-equivalence capability", [helperEquivalenceFamily]);
    }
    for (const helper of helpers) {
      const issue = helperEquivalenceProblem(helper, file.helperEquivalenceVersion);
      if (issue) addLimit(file.filePath, issue, [helperEquivalenceFamily], "not-collected", helper.start?.line);
    }
    const types = new Map<string, number>();
    for (const name of file.types) types.set(name, (types.get(name) ?? 0) + 1);
    const module: Entity = {
      certainty: "syntax", id: idOf("wgsl", "module", file.filePath, "module", 1, 1), kind: "module",
      location: { column: 1, file: file.filePath, line: 1 }, name: file.filePath, provider: "wgsl", qualifiedName: "module", subkind: "wgsl",
    };
    entities.push(module);
    if (file.unavailable === undefined) emitWeslImports(file, module);

    if (file.irOnly !== undefined) {
      addLimit(file.filePath, file.irOnly.unavailable, ["site:call", "relation:calls"]);
      if (file.irOnly.error !== undefined) {
        const errorLocation = file.irOnly.errorSpans?.find(({ start }) => start !== undefined)?.start;
        const unlowered = !file.irOnly.weslCompiled && (/\.wesl$/iu.test(file.filePath) || (file.imports?.length ?? 0) > 0);
        const detail = file.irOnly.weslCompiled ? file.irOnly.error : unlowered
          ? `Naga IR 30.0.2 is not collected for unlowered WESL: ${file.irOnly.error}`
          : `Naga IR 30.0.2 could not parse source: ${file.irOnly.error}`;
        addLimit(file.filePath, detail, ["declaration", nagaIrFamilyBase, nagaIrFamily], unlowered ? "not-collected" : "parse-error",
          errorLocation?.line, errorLocation?.column, undefined, undefined, file.irOnly.message);
        continue;
      }
      for (const fact of file.irOnly.functions) {
        if (fact.locationDerived || fact.start === undefined || fact.end === undefined ||
          fact.end.line < fact.start.line || (fact.end.line === fact.start.line && fact.end.column <= fact.start.column)) {
          addLimit(file.filePath, `Naga IR location for ${fact.name} is derived or invalid`, ["declaration", nagaIrFamilyBase, nagaIrFamily]);
          continue;
        }
        const location: Location = {
          column: fact.start.column, endColumn: fact.end.column, endLine: fact.end.line,
          file: file.filePath, line: fact.start.line,
        };
        const declaration: Entity = {
          attrs: wgslIrDeclarationAttrs(fact),
          certainty: "compiler", id: idOf("wgsl", "declaration", file.filePath, fact.name, location.line, location.column),
          kind: "declaration", location, name: fact.name, provider: "wgsl", qualifiedName: fact.name, subkind: "function",
        };
        entities.push(declaration);
        relations.push({ certainty: "syntax", from: module.id, kind: "contains", location, provider: "wgsl", resolved: true, to: declaration.id });
      }
      continue;
    }

    if (file.unavailable !== undefined) {
      addLimit(file.filePath, `WGSL parser could not collect facts: ${file.unavailable}`, unavailableFamilies);
      continue;
    }
    if (file.error !== undefined) {
      const detail = `WGSL syntax parse failed: ${file.error}`;
      const families = ["declaration", "site:call", "relation:calls", nagaIrFamilyBase, nagaIrFamily];
      addLimit(file.filePath, detail, families, "parse-error");
      addLimit(file.filePath, `WGSL facts are unavailable after syntax parse failure: ${file.error}`, families, "not-collected");
      continue;
    }
    if (file.gap !== undefined) {
      const resolution = file.gap.family.startsWith("wesl") ? "no WESL resolution" : "no conditional-compilation resolution";
      addLimit(
        file.filePath,
        `WGSL unsupported-composition (${file.gap.family}, count=${file.gap.count}): ${resolution}`,
        ["declaration", "site:call", "relation:calls", nagaIrFamilyBase, nagaIrFamily],
      );
      continue;
    }
    if (file.irError !== undefined) {
      const errorLocation = file.irErrorSpans?.find(({ start }) => start !== undefined)?.start;
      addLimit(file.filePath, `Naga IR 30.0.2 unavailable: ${file.irError}`,
        [nagaIrFamilyBase, nagaIrFamily], "not-collected", errorLocation?.line, errorLocation?.column, undefined, undefined, file.irMessage);
    }

    const declarationsByName = new Map<string, Entity[]>();
    const declarations = new Map<WgslFunctionFact, Entity>();
    for (const fact of file.functions) {
      const location = functionLocation(fact);
      if (location === undefined) {
        addLimit(file.filePath, `WGSL function ${fact.name} has an invalid UTF-8 source span`, ["declaration", "site:call", "relation:calls", nagaIrFamilyBase, nagaIrFamily]);
        continue;
      }
      const attrs = wgslIrDeclarationAttrs({
        ...(fact.stage === undefined ? {} : { stage: fact.stage }),
        ...(fact.canonicalForm === undefined ? {} : {
          canonicalCertainty: "structural (IR)", canonicalForm: fact.canonicalForm,
          canonicalKind: "naga-ir", canonicalVersion: "30.0.2", isTrivial: fact.isTrivial,
        }),
        ...(fact.helperEquivalenceVersion === undefined ? {} : {
          helperEquivalenceError: fact.helperEquivalenceError,
          helperEquivalenceForm: fact.helperEquivalenceForm, helperEquivalenceVersion: fact.helperEquivalenceVersion,
        }),
      });
      const declaration: Entity = {
        ...(attrs === undefined ? {} : { attrs }),
        certainty: "syntax", id: idOf("wgsl", "declaration", file.filePath, fact.name, location.line, location.column),
        kind: "declaration", location, name: fact.name, provider: "wgsl", qualifiedName: fact.name, subkind: "function",
      };
      entities.push(declaration);
      declarations.set(fact, declaration);
      declarationsByName.set(fact.name, [...(declarationsByName.get(fact.name) ?? []), declaration]);
      relations.push({ certainty: "syntax", from: module.id, kind: "contains", location, provider: "wgsl", resolved: true, to: declaration.id });
      if (fact.stageConflict) addLimit(file.filePath, `WGSL entry stage for ${fact.name} is ambiguous`, ["declaration"], "not-collected", location.line);
      if (fact.canonicalForm === undefined && file.irError === undefined) {
        addLimit(file.filePath, `Naga IR 30.0.2 did not provide a unique structural form for ${fact.name}`, [nagaIrFamilyBase, nagaIrFamily], "not-collected", location.line);
      }
    }

    for (const fact of file.functions) {
      const caller = declarations.get(fact);
      const functionLocationValue = functionLocation(fact);
      if (caller === undefined || functionLocationValue === undefined) continue;
      for (const call of fact.calls) {
        if (call.start === undefined || call.end === undefined || call.phrase[1] <= call.phrase[0]) {
          addLimit(file.filePath, `WGSL call ${call.name} has an invalid UTF-8 source span`, ["site:call", "relation:calls"], "not-collected", functionLocationValue.line);
          continue;
        }
        const location: Location = {
          column: call.start.column, endColumn: call.end.column, endLine: call.end.line,
          file: file.filePath, line: call.start.line,
        };
        const candidates = declarationsByName.get(call.name) ?? [];
        const shadowed = file.irError !== undefined && fact.bindings.some(({ kind, name, nameSpan }) => name === call.name &&
          (kind === "parameter" || nameSpan[1] <= call.nameSpan[0]));
        const irCall = fact.irCalls?.find(({ callee, span }) => callee === call.name &&
          span.start === call.nameSpan[0] && span.end >= call.nameSpan[1] && span.end <= call.phrase[1]);
        const constructor = isWgslConstructor(call.name, types);
        const builtin = isWgslBuiltin(call.name);
        const syntaxKind = candidates.length === 1 ? "user" : candidates.length > 1 ? "unknown" :
          constructor ? "constructor" : builtin ? "builtin" : "unknown";
        const witnessedTarget = irCall?.callKind === "user" && irCall.target === call.name && candidates.length === 1
          ? candidates[0]
          : undefined;
        const callKind = !call.nameSpanValid || (irCall === undefined && shadowed)
          ? "unknown"
          : irCall === undefined ? syntaxKind : irCall.callKind;
        const target = callKind === "user" ? witnessedTarget ?? (irCall === undefined ? candidates[0] : undefined) : undefined;
        const resolved = callKind === "constructor" || callKind === "builtin" || target !== undefined;
        const site: Entity = {
          attrs: { callKind, resolved, targetName: call.name, ...(target === undefined ? {} : { targetFile: file.filePath }) },
          certainty: "syntax",
          id: siteIdOf("wgsl", "call", file.filePath, location.line, location.column, location.endLine, location.endColumn),
          kind: "site", location, provider: "wgsl", subkind: "call", text: call.name,
        };
        entities.push(site);
        relations.push({ certainty: "syntax", from: caller.id, kind: "contains", location, provider: "wgsl", resolved: true, to: site.id });
        relations.push({
          attrs: { callKind, targetName: call.name, ...(target === undefined ? {} : { targetFile: file.filePath }) },
          certainty: "syntax", from: site.id, kind: "calls", location, provider: "wgsl", resolved,
          ...(resolved && (callKind === "constructor" || callKind === "builtin") ? { external: true } : {}), site: site.id,
          ...(target === undefined ? { toText: call.name } : { to: target.id }),
        });
        if (!resolved) {
          const reason = !call.nameSpanValid ? "has a callee span that does not match the authored source" :
            irCall?.callKind === "user" && irCall.target !== call.name ? "has an unresolved Naga syntax witness" :
            shadowed ? "may be shadowed by a parameter or earlier local" : candidates.length > 1 ? "has duplicate declarations" : "has no unique local target";
          addLimit(file.filePath, `WGSL call target ${call.name} ${reason}`, ["relation:calls"], "not-collected", location.line);
        }
      }
    }
  }

  for (const filePath of universe) {
    if (!captured.has(filePath)) addLimit(filePath, "WGSL source was selected but not captured, so its facts are unknown", unavailableFamilies, "not-collected");
  }
  const syntaxCanonicalLimit: Limit = {
    detail: "WGSL syntax canonical forms are not collected", kind: "not-collected", provider: "wgsl",
  };
  limits.push(syntaxCanonicalLimit);
  limitFamilies.set(syntaxCanonicalLimit, [syntaxCanonicalFamily]);

  const importsCollected = facts.files.every((file) => file.unavailable !== undefined || file.imports !== undefined);
  return {
    collected: new Set([
      "module", "declaration", "site",
      ...(importsCollected ? ["site:import", "imports"] : []),
      ...(facts.syntaxCollected ? ["site:call", "relation:calls"] : []),
      nagaIrFamilyBase, nagaIrFamily,
      ...(helperCollected ? [helperEquivalenceFamily] : []),
    ]),
    entities, limitFamilies, limits, provider: "wgsl", relations, universe,
  };
};
