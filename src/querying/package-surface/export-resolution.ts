/** Purpose: Resolve effective exports across local modules, including star conflicts and cycles. */
import * as ts from "typescript7/ast";
import type { Node, SourceFile } from "typescript7/ast";
import { nameOf } from "../ts7-evidence/declarations";
import type { PackageBindings } from "./bindings";

const explicitExportNames = (source: SourceFile): Set<string> => {
  const names = new Set<string>();
  for (const statement of source.statements) {
    if (ts.isExportAssignment(statement) && !statement.isExportEquals) names.add("default");
    if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause;
      if (clause && ts.isNamespaceExport(clause)) names.add(clause.name.text);
      else if (clause) for (const item of clause.elements) names.add(item.name.text);
    }
    const modifiers = statement.getModifiers() ?? [];
    if (!modifiers.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword)) continue;
    if (modifiers.some(({ kind }) => kind === ts.SyntaxKind.DefaultKeyword)) {
      names.add("default");
      continue;
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        const addBinding = (name: ts.BindingName): void => {
          if (ts.isIdentifier(name)) names.add(name.text);
          else for (const element of name.elements) {
            if (element.name) addBinding(element.name);
          }
        };
        addBinding(declaration.name);
      }
    } else if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) || ts.isEnumDeclaration(statement) || ts.isModuleDeclaration(statement)) {
      if (statement.name !== undefined && ts.isIdentifier(statement.name)) names.add(statement.name.text);
    }
  }
  return names;
};

type ExportCandidateDeclarations = Map<string, Node[]>;
type ExportCandidates = Map<string, ExportCandidateDeclarations>;
interface ExportModule {
  readonly explicit: Set<string>;
  readonly named: { readonly exported: string; readonly imported: string; readonly missing: string | undefined; readonly target: SourceFile }[];
  readonly namespaces: { readonly name: string; readonly source: SourceFile }[];
  readonly stars: SourceFile[];
  readonly unresolvedStars: string[];
  readonly exports: ExportCandidates;
  readonly ambiguous: Set<string>;
}

const addCandidates = (into: ExportCandidates, name: string, nodes: readonly Node[], bindings: PackageBindings): boolean => {
  const candidates = into.get(name) ?? new Map<string, Node[]>();
  let changed = !into.has(name);
  for (const node of nodes) {
    const identity = `${bindings.file(node.getSourceFile())}:${nameOf(node) ?? name}`;
    const declarations = candidates.get(identity) ?? [];
    if (!declarations.includes(node)) {
      declarations.push(node);
      candidates.set(identity, declarations);
      changed = true;
    }
  }
  into.set(name, candidates);
  return changed;
};

const checkerExports = (source: SourceFile, bindings: PackageBindings): ExportCandidates => {
  const exports: ExportCandidates = new Map();
  for (const [name, nodes] of bindings.declarations(source)) addCandidates(exports, name, nodes, bindings);
  return exports;
};

const hasValueShadow = (candidates: ExportCandidateDeclarations | undefined): boolean =>
  candidates !== undefined && [...candidates.values()].flat().some((node) => !ts.isSourceFile(node));

export const inspectExportSurface = (entry: SourceFile, bindings: PackageBindings): {
  readonly ambiguous: readonly { readonly filePath: string; readonly name: string }[];
  readonly files: readonly string[];
  readonly issues: readonly string[];
} => {
  const files = new Set<string>();
  const issues = new Set<string>();
  const modules = new Map<SourceFile, ExportModule>();
  const visit = (source: SourceFile): void => {
    if (modules.has(source)) return;
    const filePath = bindings.file(source);
    files.add(filePath);
    if (source.statements.some((statement) => ts.isExportAssignment(statement) && statement.isExportEquals))
      issues.add(`${filePath} uses unsupported export =`);

    const module: ExportModule = { explicit: explicitExportNames(source), named: [], namespaces: [], stars: [], unresolvedStars: [], exports: new Map(), ambiguous: new Set() };
    modules.set(source, module);
    for (const declaration of source.statements) {
      if (!ts.isExportDeclaration(declaration) || !declaration.moduleSpecifier ||
        !ts.isStringLiteralLikeNode(declaration.moduleSpecifier)) continue;
      const specifier = declaration.moduleSpecifier.text;
      const target = bindings.target(declaration);
      const clause = declaration.exportClause;
      if (target === undefined) {
        // Named and namespace forms are reported by the name they expose; a bare star has none.
        if (!clause)
          module.unresolvedStars.push(`${filePath} has an unresolved re-export ${specifier}`);
        continue;
      }
      if (clause && ts.isNamedExports(clause)) {
        for (const item of clause.elements) {
          const imported = (item.propertyName ?? item.name).text;
          const exported = item.name.text;
          const missing = !bindings.declarations(target).get(imported)?.length
            ? `${filePath} re-exports missing name ${imported} from ${specifier}`
            : undefined;
          module.named.push({ exported, imported, missing, target });
          const declarations = bindings.declarations(source).get(exported);
          if (declarations !== undefined) addCandidates(module.exports, exported, declarations, bindings);
        }
      } else if (!clause) {
        module.stars.push(target);
      } else {
        module.namespaces.push({ name: clause.name.text, source: target });
      }
      if (!bindings.external(target)) visit(target);
    }
    const checker = checkerExports(source, bindings);
    for (const name of module.explicit) if (!module.exports.has(name)) {
      const declarations = checker.get(name);
      if (declarations !== undefined) module.exports.set(name, declarations);
    }
    for (const [name, declarations] of checker) for (const nodes of declarations.values()) for (const node of nodes) {
      if (!ts.isSourceFile(node) || bindings.external(node)) continue;
      module.namespaces.push({ name, source: node });
      visit(node);
    }
  };
  visit(entry);

  // Resolve star graphs to a fixed point: diamonds deduplicate and cycles keep declarations found on another branch.
  let changed = true;
  while (changed) {
    changed = false;
    for (const module of modules.values()) for (const target of module.stars) {
      const targetExports = modules.get(target)?.exports ?? checkerExports(target, bindings);
      for (const [name, candidates] of targetExports) {
        if (name === "default" || module.explicit.has(name)) continue;
        changed = addCandidates(module.exports, name, [...candidates.values()].flat(), bindings) || changed;
      }
    }
  }

  // Ambiguity belongs to the module where stars meet, then follows named aliases outward.
  let ambiguityChanged = true;
  while (ambiguityChanged) {
    ambiguityChanged = false;
    for (const module of modules.values()) {
      for (const [name, candidates] of module.exports) {
        if (!module.explicit.has(name) && candidates.size > 1 && !module.ambiguous.has(name)) {
          module.ambiguous.add(name);
          ambiguityChanged = true;
        }
      }
      for (const { exported, imported, target } of module.named) {
        const targetModule = modules.get(target);
        if (targetModule?.ambiguous.has(imported) && !module.ambiguous.has(exported)) {
          module.ambiguous.add(exported);
          ambiguityChanged = true;
        }
      }
      for (const target of module.stars) for (const name of modules.get(target)?.ambiguous ?? []) {
        if (name !== "default" && !module.explicit.has(name) && !module.ambiguous.has(name)) {
          module.ambiguous.add(name);
          ambiguityChanged = true;
        }
      }
    }
  }

  // A named re-export exposes one name of its target, so only that name's chain can lose anything.
  const followed = new Set<string>();
  const followName = (source: SourceFile, name: string): void => {
    const module = modules.get(source);
    const key = `${source.fileName}\u0000${name}`;
    if (module === undefined || followed.has(key)) return;
    followed.add(key);
    if (module.explicit.has(name)) {
      followNamed(module, (exported) => exported === name);
    } else if (name !== "default") {
      if ((module.exports.get(name)?.size ?? 0) === 0) for (const issue of module.unresolvedStars) issues.add(issue);
      for (const star of module.stars) followName(star, name);
    }
  };
  const followNamed = (module: ExportModule, exposes: (name: string) => boolean): void => {
    for (const { exported, imported, missing, target } of module.named) {
      if (!exposes(exported)) continue;
      if (missing !== undefined) issues.add(missing);
      followName(target, imported);
    }
  };
  const visitVisible = (source: SourceFile, owner: ExportModule, prefix: string, ancestors: ReadonlySet<SourceFile>, hidden: ReadonlySet<string>): void => {
    if (ancestors.has(source)) return;
    const module = modules.get(source);
    if (module === undefined) return;
    const inside = new Set([...ancestors, source]);
    for (const name of module.explicit) {
      if (!hidden.has(name) && (module.exports.get(name)?.size ?? 0) === 0)
        issues.add(`${prefix}${name} resolves to no declaration`);
    }
    for (const issue of module.unresolvedStars) issues.add(issue);
    followNamed(module, (name) => !hidden.has(name));
    for (const namespace of module.namespaces) {
      const shadowed = hasValueShadow(owner.exports.get(namespace.name)) || hasValueShadow(module.exports.get(namespace.name));
      const namespaceOwner = modules.get(namespace.source);
      if (!hidden.has(namespace.name) && !shadowed && !owner.ambiguous.has(namespace.name) && namespaceOwner !== undefined)
        visitVisible(namespace.source, namespaceOwner, `${prefix}${namespace.name}.`, inside, new Set());
    }
    const hiddenByModule = new Set([...hidden, ...module.explicit, "default"]);
    for (const star of module.stars) visitVisible(star, owner, prefix, inside, hiddenByModule);
  };
  visitVisible(entry, modules.get(entry)!, "", new Set(), new Set());

  const ambiguous: { filePath: string; name: string }[] = [];
  const namespaceReachable = new Set<SourceFile>();
  const visitNamespaces = (source: SourceFile): void => {
    if (namespaceReachable.has(source)) return;
    namespaceReachable.add(source);
    for (const { source: target } of modules.get(source)?.namespaces ?? []) visitNamespaces(target);
  };
  visitNamespaces(entry);
  for (const [source, module] of modules) {
    const filePath = bindings.file(source);
    for (const name of module.ambiguous) {
      ambiguous.push({ filePath, name });
      if (source === entry || namespaceReachable.has(source)) issues.add(`${filePath} has ambiguous star export ${name}`);
    }
  }
  return { ambiguous, files: [...files].sort(), issues: [...issues].sort() };
};
