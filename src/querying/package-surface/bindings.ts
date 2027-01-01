/** Purpose: Materialize only the checker bindings reachable from a package's declared entries. */
import * as ast from "typescript7/ast";
import type { Node, SourceFile } from "typescript7/ast";
import type { Symbol as CompilerSymbol } from "typescript7/sync";
import { paired } from "../ts7-evidence/semantics";
import type { QuerySession } from "../ts7-session";
import { projectPath } from "../ts7-symbols";
import type { PackageEntryFact } from "./types";

export interface PackageBindings {
  readonly session: QuerySession;
  readonly file: (source: SourceFile) => string;
  readonly external: (source: SourceFile) => boolean;
  readonly target: (declaration: ast.ExportDeclaration) => SourceFile | undefined;
  readonly declarations: (source: SourceFile) => ReadonlyMap<string, Node[]>;
}

// A merged value and type can expose both a local declaration and a forwarding specifier.
// Resolve each forwarding site before combining its declarations with the local ones.
function declarationsOf(session: QuerySession, symbols: readonly CompilerSymbol[]) {
  const raw = paired(symbols, session.symbolDeclarations(symbols));
  const sites = [...raw.values()].flat().filter((node) => node !== undefined);
  const specifiers = sites.filter(ast.isExportSpecifier);
  const locals = paired(specifiers, session.exportLocalTargets(specifiers));
  const names = sites.flatMap((node): Node[] => {
    if (ast.isExportAssignment(node) && ast.isIdentifier(node.expression)) return [node.expression];
    if (ast.isImportSpecifier(node) || ast.isNamespaceImport(node) || ast.isNamespaceExport(node) ||
      ast.isImportClause(node) && node.name) return [node.name!];
    return [];
  });
  const references = paired(names, session.symbols(names));
  const aliases = [...locals.values(), ...references.values()].filter((symbol) => symbol !== undefined);
  const resolved = paired(aliases, session.aliases(aliases));
  const all = [...new Set([...symbols, ...aliases, ...resolved.values()].filter((symbol) => symbol !== undefined))];
  const declarations = paired(all, session.symbolDeclarations(all));
  const values = paired(all, session.valueDeclarations(all));
  const complete = (symbol: CompilerSymbol) => (!symbol.valueDeclaration || values.get(symbol) !== undefined) &&
    declarations.get(symbol)?.includes(undefined) === false;

  const expand = (symbol: CompilerSymbol): Node[] => {
    if (!complete(symbol)) return [];
    const nodes: Node[] = [];
    for (const site of raw.get(symbol) ?? []) {
      if (!site) return [];
      let target: CompilerSymbol | undefined;
      if (ast.isExportSpecifier(site)) target = locals.get(site);
      else if (ast.isExportAssignment(site) && ast.isIdentifier(site.expression)) target = references.get(site.expression);
      else if (ast.isImportSpecifier(site) || ast.isNamespaceImport(site) || ast.isNamespaceExport(site) || ast.isImportClause(site))
        target = site.name && references.get(site.name);
      else {
        nodes.push(ast.isExportAssignment(site) ? site.expression : site);
        continue;
      }
      const binding = target && resolved.get(target);
      if (!target || !complete(target) || !binding || !complete(binding)) return [];
      const destinations = declarations.get(binding);
      if (!destinations?.length) return [];
      for (const node of destinations) {
        if (!node || ast.isExportSpecifier(node) || ast.isImportSpecifier(node)) return [];
        nodes.push(ast.isExportAssignment(node) ? node.expression : node);
      }
    }
    return [...new Set(nodes)];
  };
  return paired(symbols, symbols.map(expand));
}

export function packageBindings(
  session: QuerySession, rootDirectory: string, entries: readonly PackageEntryFact[],
): PackageBindings {
  const tables = new Map<SourceFile, Map<string, Node[]>>();
  const targets = new Map<ast.ExportDeclaration, SourceFile>();
  const file = (source: SourceFile) => projectPath(source, rootDirectory, session);
  const external = (source: SourceFile) => session.isDependency(source) || file(source).split("/").includes("node_modules");
  const queue = new Set<SourceFile>();
  const add = (source: SourceFile | undefined) => {
    if (source && !tables.has(source)) queue.add(source);
  };
  for (const entry of entries) if (entry.state === "resolved" && entry.module) add(session.sourceFor(entry.module));
  while (queue.size) {
    const sources = [...queue];
    queue.clear();
    const modules = paired(sources, session.moduleSymbols(sources));
    const symbols = [...modules.values()].filter((symbol) => symbol !== undefined);
    const exports = paired(symbols, session.exportsOfModules(symbols));
    const nodes = declarationsOf(session, [...exports.values()].flat());
    for (const source of sources) {
      const symbol = modules.get(source);
      const table = new Map<string, Node[]>();
      tables.set(source, table);
      for (const item of symbol ? exports.get(symbol) ?? [] : []) table.set(item.name, nodes.get(item)!);
    }
    const installed: ast.ExportDeclaration[] = [];
    for (const source of sources) {
      if (external(source)) continue;
      for (const statement of source.statements) {
        if (!ast.isExportDeclaration(statement) || !statement.moduleSpecifier) continue;
        const decision = session.resolutionOf(statement.moduleSpecifier);
        const target = decision.file && session.sourceFor(decision.file);
        if (target) {
          targets.set(statement, target);
          add(target);
        } else if (decision.state === "external" && decision.file) installed.push(statement);
      }
      for (const group of tables.get(source)!.values()) {
        for (const node of group) if (ast.isSourceFile(node) && !external(node)) add(node);
      }
    }
    const imported = paired(installed, session.symbols(installed.map((item) => item.moduleSpecifier!)));
    const owners = [...imported.values()].filter((symbol) => symbol !== undefined);
    const handles = paired(owners, session.symbolDeclarations(owners));
    for (const [statement, symbol] of imported) {
      const group = symbol && handles.get(symbol);
      if (group?.length !== 1 || !group[0] || !ast.isSourceFile(group[0]) || !session.isDependency(group[0])) continue;
      targets.set(statement, group[0]);
      add(group[0]);
    }
  }
  return { session, file, external, target: (node) => targets.get(node), declarations: (source) => tables.get(source)! };
}
