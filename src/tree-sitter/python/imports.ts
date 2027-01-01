import { siteIdOf, type Entity, type Location, type Relation } from "../../engine/schema";
import { createPythonPathIndex, discoverPythonRoots, resolvePythonModulePath } from "./roots";
import type {
  PyBoundImport, PyImportEntry, PyModuleTarget, PyResolvedImportIndex,
  PyResolvedSymbol, ResolvePythonImports,
} from "./types";

type Failure = Extract<PyResolvedSymbol, { readonly outcome: "failed" }>;
interface ImportedMember {
  readonly symbol: PyResolvedSymbol;
  readonly submodule?: PyModuleTarget;
}
interface RelationGroup {
  readonly relation: Relation;
  readonly names: string[];
}

const failed = (reason: Failure["reason"], detail: string, candidateCount?: number): Failure => ({
  outcome: "failed", reason, detail, ...(candidateCount === undefined ? {} : { candidateCount }),
});

const targetFailure = (target: PyModuleTarget): Failure => target.kind === "ambiguous"
  ? failed("ambiguous", target.detail, target.candidateCount)
  : target.kind === "unresolved"
    ? failed("unresolved", target.detail)
    : failed("unresolved", "module target is not a symbol");

const importSpecifier = (entry: PyImportEntry): string => entry.kind === "import"
  ? entry.fullModulePath
  : `${".".repeat(entry.dots)}${entry.modulePath}`;

const entryLocation = (provider: string, file: string, entry: PyImportEntry): { readonly id: string; readonly location: Location } => {
  const [line, column, endLine, endColumn] = entry.siteKey.split(":").map(Number);
  return {
    id: siteIdOf(provider, "import", file, line!, column!, endLine!, endColumn!),
    location: { file, line: line!, column: column!, endLine: endLine!, endColumn: endColumn! },
  };
};

const moduleEntity = (target: PyModuleTarget, modulesByFile: ReadonlyMap<string, Entity>): Entity | undefined =>
  target.kind === "module" ? modulesByFile.get(target.file) : undefined;

const childModule = (
  base: Extract<PyModuleTarget, { readonly kind: "module" | "namespace" }>,
  name: string,
  files: Readonly<Record<string, string>>,
  roots: readonly string[],
  pathIndex: ReturnType<typeof createPythonPathIndex>,
): PyModuleTarget => {
  const target = resolvePythonModulePath(
    1, name, base.kind === "module" ? base.file : `${base.dir}/__init__.py`, files, roots, pathIndex,
  );
  return base.rootKind !== undefined && (target.kind === "module" || target.kind === "namespace")
    ? { ...target, rootKind: base.rootKind } : target;
};

export const resolvePythonImports: ResolvePythonImports = ({
  files, extractedByFile, modulesByFile, declarationsByFile, provider,
}) => {
  const roots = discoverPythonRoots(files);
  const pathIndex = createPythonPathIndex(files);
  const relations = new Map<string, RelationGroup>();
  const resolvedImports = new Map<string, PyResolvedImportIndex>();

  function resolveModuleMember(
    moduleFile: string,
    memberName: string,
    depth = 0,
    visited = new Set<string>(),
  ): PyResolvedSymbol {
    if (depth > 8) return failed("unresolved", `re-export depth exceeded while resolving '${memberName}'`);
    const key = `${moduleFile}#${memberName}`;
    if (visited.has(key)) return failed("unresolved", `re-export cycle while resolving '${memberName}'`);
    const nextVisited = new Set(visited).add(key);
    const extracted = extractedByFile.get(moduleFile);
    const scope = extracted?.scopes.find(({ id }) => id === "module");
    if (extracted === undefined || scope === undefined) return failed("unresolved", `module '${moduleFile}' has no extracted scope`);

    const bindings = scope.bindings.filter(({ name }) => name === memberName);
    const imports = extracted.imports.filter(({ boundName, scopeId }) => boundName === memberName && scopeId === "module");
    const definitions = bindings.filter(({ kind }) => kind === "def" || kind === "class");
    const writes = bindings.filter(({ kind }) => kind === "assign" || kind === "del" || kind === "loop");
    const hasImport = bindings.some(({ kind }) => kind === "import") || imports.some(({ kind }) => kind === "from");

    if ((definitions.length > 0 || hasImport) && writes.length > 0) {
      return failed("reassigned", `module member '${memberName}' is rebound in '${moduleFile}'`);
    }
    if (bindings.some(({ conditional }) => conditional) || imports.some(({ conditional }) => conditional)) {
      return failed("conditional-import", `module member '${memberName}' is conditional in '${moduleFile}'`);
    }
    if (scope.lastStarImportOrder >= 0 && bindings.some(({ order }) => order < scope.lastStarImportOrder)) {
      return failed("star-import", `module member '${memberName}' is shadowed by a star import in '${moduleFile}'`);
    }
    if (definitions.length > 0 && hasImport) {
      return failed("ambiguous", `module member '${memberName}' has both a declaration and import in '${moduleFile}'`);
    }
    if (bindings.length === 0 && imports.length === 0) {
      return scope.lastStarImportOrder >= 0
        ? failed("star-import", `module member '${memberName}' may come from a star import in '${moduleFile}'`)
        : failed("unresolved", `module member '${memberName}' is not bound in '${moduleFile}'`);
    }
    if (definitions.length === 0 && !hasImport && writes.length > 0) {
      return failed("dynamic", `module member '${memberName}' is assigned dynamically in '${moduleFile}'`);
    }

    if (definitions.length > 0) {
      const declaration = (declarationsByFile.get(moduleFile) ?? []).filter((entity) =>
        entity.kind === "declaration" && (entity.subkind === "function" || entity.subkind === "class") &&
        entity.name === memberName && definitions.some(({ startLine }) => startLine === entity.location.line));
      if (declaration.length === 1) {
        const [entity] = declaration;
        return {
          outcome: "resolved", targetFile: moduleFile, targetName: memberName,
          entityId: entity!.id, ...(entity!.qualifiedName === undefined ? {} : { qualifiedName: entity!.qualifiedName }),
        };
      }
      return declaration.length > 1
        ? failed("ambiguous", `module member '${memberName}' has multiple declarations in '${moduleFile}'`, declaration.length)
        : failed("unresolved", `module member '${memberName}' has no declaration entity in '${moduleFile}'`);
    }

    const explicitImports = imports.filter(({ kind, importedName }) => kind === "from" && importedName !== undefined);
    if (explicitImports.length !== 1) {
      return explicitImports.length > 1
        ? failed("ambiguous", `module member '${memberName}' has multiple imports in '${moduleFile}'`, explicitImports.length)
        : failed("unresolved", `module member '${memberName}' is not a static re-export in '${moduleFile}'`);
    }
    const [entry] = explicitImports;
    const target = resolvePythonModulePath(entry!.dots, entry!.modulePath, moduleFile, files, roots, pathIndex);
    return resolveImportedMember(target, entry!.importedName!, depth + 1, nextVisited).symbol;
  }

  function resolveImportedMember(target: PyModuleTarget, name: string, depth: number, visited: Set<string>): ImportedMember {
    if (target.kind === "external") return { symbol: { outcome: "external", specifier: target.specifier } };
    if (target.kind === "ambiguous" || target.kind === "unresolved") return { symbol: targetFailure(target) };
    if (target.kind === "namespace") {
      const submodule = childModule(target, name, files, roots, pathIndex);
      return submodule.kind === "module" || submodule.kind === "namespace"
        ? { symbol: failed("unresolved", `'${name}' is a submodule of namespace '${target.dir}'`), submodule }
        : { symbol: targetFailure(submodule) };
    }

    const symbol = resolveModuleMember(target.file, name, depth, visited);
    if (!target.isPackage) return { symbol };
    if (extractedByFile.get(target.file)?.scopes.some(({ id }) => id === "module") !== true) return { symbol };
    const submodule = childModule(target, name, files, roots, pathIndex);
    if (submodule.kind !== "module" && submodule.kind !== "namespace") return { symbol };
    if (symbol.outcome === "resolved" || symbol.outcome === "external" ||
      (symbol.outcome === "failed" && symbol.reason === "ambiguous")) {
      return { symbol: failed("ambiguous", `'${name}' is both a package symbol and submodule`, 2), submodule };
    }
    return symbol.outcome === "failed" && symbol.reason === "unresolved"
      ? { symbol: failed("unresolved", `'${name}' is a submodule, not a package symbol`), submodule }
      : { symbol };
  }

  const recordRelation = (file: string, entry: PyImportEntry, target: PyModuleTarget, failure?: Failure): void => {
    const { id, location } = entryLocation(provider, file, entry);
    const importedName = entry.importedName ?? entry.fullModulePath;
    const attrs: Record<string, string | number | readonly string[]> = { names: [importedName] };
    if ((target.kind === "module" || target.kind === "namespace") && target.rootKind !== undefined) attrs.rootKind = target.rootKind;
    let to: string | undefined;
    let toText: string | undefined;
    let resolved = true;
    let external = false;

    if (target.kind === "module") {
      const entity = moduleEntity(target, modulesByFile);
      if (entity === undefined) {
        resolved = false;
        toText = target.file;
        attrs.reason = "unresolved";
        attrs.detail = `module file '${target.file}' has no module entity`;
      } else to = entity.id;
    } else if (target.kind === "namespace") toText = target.dir || ".";
    else if (target.kind === "external") {
      toText = target.specifier;
      external = true;
      attrs.reason = "external";
    } else {
      resolved = false;
      toText = entry.importedName === undefined ? importSpecifier(entry) : `${importSpecifier(entry)}.${entry.importedName}`;
      attrs.reason = target.kind;
      attrs.detail = target.detail;
      if (target.kind === "ambiguous") attrs.candidateCount = target.candidateCount;
    }

    if (failure !== undefined) {
      resolved = false;
      to = undefined;
      toText = `${importSpecifier(entry)}.${entry.importedName ?? ""}`.replace(/\.$/u, "");
      attrs.reason = failure.reason;
      attrs.detail = failure.detail;
      if (failure.candidateCount !== undefined) attrs.candidateCount = failure.candidateCount;
    }

    const relation: Relation = {
      attrs, certainty: "syntax", from: id, kind: "imports", location, provider,
      resolved, ...(external ? { external: true } : {}),
      ...(to === undefined ? { toText: toText ?? importSpecifier(entry) } : { to }), site: id,
    };
    const key = `${id}>${to ?? toText ?? ""}`;
    const group = relations.get(key);
    if (group === undefined) relations.set(key, { relation, names: [importedName] });
    else group.names.push(importedName);
  };

  const addBinding = (
    bindings: PyBoundImport[], entry: PyImportEntry, target: PyModuleTarget,
    prefixSegments = entry.kind === "import" && entry.alias === undefined ? entry.fullModulePath.split(".") : [entry.boundName],
  ): void => {
    if (entry.conditional) {
      bindings.push({ kind: "conditional", scopeId: entry.scopeId, boundName: entry.boundName, detail: "import is conditional" });
    } else if (target.kind === "module" || target.kind === "namespace") {
      bindings.push({ kind: "module", scopeId: entry.scopeId, boundName: entry.boundName, target, prefixSegments });
    } else if (target.kind === "external") {
      bindings.push({ kind: "external", scopeId: entry.scopeId, boundName: entry.boundName, prefixSegments, specifier: target.specifier });
    } else if (target.kind === "ambiguous") {
      bindings.push({ kind: "ambiguous", scopeId: entry.scopeId, boundName: entry.boundName, detail: target.detail, candidateCount: target.candidateCount });
    } else bindings.push({ kind: "unresolved", scopeId: entry.scopeId, boundName: entry.boundName, detail: target.detail });
  };

  for (const [file, extracted] of extractedByFile) {
    const bindings: PyBoundImport[] = [];
    for (const entry of extracted.imports) {
      if (entry.kind === "star") {
        const target = resolvePythonModulePath(entry.dots, entry.modulePath, file, files, roots, pathIndex);
        recordRelation(file, entry, target);
        continue;
      }
      if (entry.kind === "import") {
        const target = resolvePythonModulePath(0, entry.fullModulePath, file, files, roots, pathIndex);
        if (entry.alias === undefined && entry.fullModulePath.split(".").length > 1 && target.kind !== "ambiguous" && target.kind !== "unresolved" && target.kind !== "external") {
          const segments = entry.fullModulePath.split(".");
          for (let end = 1; end <= segments.length; end += 1) {
            const prefix = segments.slice(0, end).join(".");
            const prefixTarget = resolvePythonModulePath(0, prefix, file, files, roots, pathIndex);
            addBinding(bindings, entry, prefixTarget, segments.slice(0, end));
            if (end === segments.length) recordRelation(file, entry, target);
          }
        } else {
          addBinding(bindings, entry, target);
          recordRelation(file, entry, target);
        }
        continue;
      }

      const base = resolvePythonModulePath(entry.dots, entry.modulePath, file, files, roots, pathIndex);
      if (base.kind === "module" || base.kind === "namespace") {
        const imported = resolveImportedMember(base, entry.importedName!, 0, new Set());
        const boundTarget = imported.submodule ?? base;
        const isSubmodule = imported.submodule !== undefined && imported.symbol.outcome === "failed" && imported.symbol.reason === "unresolved";
        if (isSubmodule) recordRelation(file, entry, boundTarget);
        else if (imported.symbol.outcome === "failed") recordRelation(file, entry, base, imported.symbol);
        else recordRelation(file, entry, boundTarget);
        if (entry.conditional) {
          bindings.push({ kind: "conditional", scopeId: entry.scopeId, boundName: entry.boundName, detail: "import is conditional" });
        } else if (isSubmodule) {
          addBinding(bindings, entry, imported.submodule);
        } else if (imported.symbol.outcome === "resolved") {
          bindings.push({ kind: "from-symbol", scopeId: entry.scopeId, boundName: entry.boundName, symbol: imported.symbol });
        } else if (imported.symbol.outcome === "external") {
          bindings.push({ kind: "external", scopeId: entry.scopeId, boundName: entry.boundName, prefixSegments: [entry.boundName], specifier: imported.symbol.specifier });
        } else if (imported.symbol.reason === "ambiguous") {
          bindings.push({ kind: "ambiguous", scopeId: entry.scopeId, boundName: entry.boundName, detail: imported.symbol.detail, candidateCount: imported.symbol.candidateCount ?? 2 });
        } else if (imported.symbol.reason === "conditional-import") {
          bindings.push({ kind: "conditional", scopeId: entry.scopeId, boundName: entry.boundName, detail: imported.symbol.detail });
        } else if (imported.symbol.reason === "reassigned") {
          bindings.push({ kind: "reassigned", scopeId: entry.scopeId, boundName: entry.boundName, detail: imported.symbol.detail });
        } else {
          bindings.push({ kind: "from-symbol", scopeId: entry.scopeId, boundName: entry.boundName, symbol: imported.symbol });
        }
      } else {
        addBinding(bindings, entry, base);
        recordRelation(file, entry, base);
      }
    }

    resolvedImports.set(file, {
      file, bindings,
      resolveModuleMember: (moduleFile, memberName) => resolveModuleMember(moduleFile, memberName),
      resolveModulePath: (dots, modulePath, fromFile) => resolvePythonModulePath(dots, modulePath, fromFile, files, roots, pathIndex),
    });
  }

  return {
    relations: [...relations.values()].map(({ relation, names }) => ({
      ...relation, attrs: { ...relation.attrs, names: [...new Set(names)] },
    })),
    resolvedImports,
  };
};
