import { describe, expect, it } from "@jest/globals";

import type { Entity } from "../../engine/schema";
import { discoverPythonRoots, findOutOfRootHint, resolvePythonModulePath } from "./roots";
import { resolvePythonImports } from "./imports";
import type { PyExtractedFile, PyImportEntry, PyScopeBinding } from "./types";

const SITE = "1:1:1:8";

const from = (
  modulePath: string,
  importedName: string,
  options: { readonly dots?: number; readonly boundName?: string; readonly siteKey?: string; readonly conditional?: boolean } = {},
): PyImportEntry => ({
  boundName: options.boundName ?? importedName, conditional: options.conditional ?? false,
  dots: options.dots ?? 0, fullModulePath: modulePath, importedName, kind: "from",
  modulePath, order: 0, scopeId: "module", siteKey: options.siteKey ?? SITE,
});

const directImport = (fullModulePath: string, boundName: string, alias?: string, siteKey = SITE): PyImportEntry => ({
  ...(alias === undefined ? {} : { alias }), boundName, conditional: false, dots: 0, fullModulePath,
  kind: "import", modulePath: "", order: 0, scopeId: "module", siteKey,
});

const binding = (
  name: string,
  kind: PyScopeBinding["kind"],
  options: { readonly line?: number; readonly conditional?: boolean; readonly order?: number } = {},
): PyScopeBinding => ({
  conditional: options.conditional ?? false, kind, name, order: options.order ?? 0,
  startColumn: 1, startLine: options.line ?? 1,
});

const extracted = (
  file: string,
  imports: readonly PyImportEntry[] = [],
  bindings: readonly PyScopeBinding[] = [],
  lastStarImportOrder = -1,
): PyExtractedFile => ({
  calls: [], file, imports,
  scopes: [{
    bindings, globals: [], id: "module", kind: "module", lastStarImportOrder, nonlocals: [], parentId: null,
  }],
});

const moduleFact = (file: string): Entity => ({
  certainty: "syntax", id: `python:module:${file}`, kind: "module", location: { file, line: 1, column: 1 }, provider: "python", subkind: "module",
});

const declaration = (file: string, name: string, line = 1): Entity => ({
  certainty: "syntax", id: `python:declaration:${file}:${name}:${line}`, kind: "declaration", location: { file, line, column: 1 },
  name, provider: "python", subkind: "function",
});

const resolve = (files: Readonly<Record<string, string>>, extractedFiles: readonly PyExtractedFile[], declarations: readonly Entity[] = []) => {
  const declarationsByFile = new Map<string, Entity[]>();
  for (const entity of declarations) declarationsByFile.set(entity.location.file, [...(declarationsByFile.get(entity.location.file) ?? []), entity]);
  return resolvePythonImports({
    declarationsByFile, extractedByFile: new Map(extractedFiles.map((item) => [item.file, item] as const)), files,
    modulesByFile: new Map(Object.keys(files).filter((file) => file.endsWith(".py")).map((file) => [file, moduleFact(file)] as const)), provider: "python",
  });
};

describe("Python import resolution", () => {
  it("discovers the source root and applies package, module, then namespace precedence", () => {
    expect(discoverPythonRoots({ "main.py": "" })).toEqual([""]);
    expect(discoverPythonRoots({ "src/main.py": "" })).toEqual(["", "src"]);
    expect(resolvePythonModulePath(0, "pkg", "main.py", {
      "pkg.py": "", "pkg/__init__.py": "", "pkg/child.py": "",
    }, [""])).toEqual({ kind: "module", file: "pkg/__init__.py", isPackage: true, rootKind: "script-folder" });
    expect(resolvePythonModulePath(0, "pkg", "main.py", { "pkg.py": "", "pkg/child.py": "" }, [""]))
      .toEqual({ kind: "module", file: "pkg.py", isPackage: false, rootKind: "script-folder" });
  });

  it("resolves relative dots and refuses a path that climbs past the repository root", () => {
    const files = { "pkg/__init__.py": "", "pkg/child.py": "", "pkg/sub/dep.py": "" };
    expect(resolvePythonModulePath(1, "", "pkg/sub/dep.py", files, [""]))
      .toEqual({ kind: "namespace", dir: "pkg/sub" });
    expect(resolvePythonModulePath(2, "child", "pkg/sub/dep.py", files, [""]))
      .toEqual({ kind: "module", file: "pkg/child.py", isPackage: false });
    expect(resolvePythonModulePath(2, "thing", "main.py", { "thing.py": "" }, [""]))
      .toEqual({ kind: "unresolved", detail: "relative import escapes repository root" });
  });

  it("resolves PEP 420 directories as namespace packages and their child modules", () => {
    const output = resolve({ "main.py": "", "pkg/codec.py": "" }, [
      extracted("main.py", [from("pkg", "codec")]),
    ]);
    expect(resolvePythonModulePath(0, "pkg", "main.py", { "pkg/codec.py": "" }, [""]))
      .toEqual({ kind: "namespace", dir: "pkg", rootKind: "script-folder" });
    expect(output.relations).toEqual([expect.objectContaining({
      kind: "imports", resolved: true, to: moduleFact("pkg/codec.py").id,
      attrs: { names: ["codec"], rootKind: "script-folder" },
    })]);
  });

  it("keeps dotted imports bound to each usable prefix, including aliases", () => {
    const files = { "a/__init__.py": "", "a/b.py": "", "main.py": "" };
    const output = resolve(files, [extracted("main.py", [
      directImport("a.b", "a", undefined, "1:1:1:8"), directImport("a.b", "c", "c", "2:1:2:12"),
    ])]);
    expect(output.resolvedImports.get("main.py")?.bindings).toEqual(expect.arrayContaining([
      expect.objectContaining({ boundName: "a", prefixSegments: ["a"], target: { kind: "module", file: "a/__init__.py", isPackage: true, rootKind: "script-folder" } }),
      expect.objectContaining({ boundName: "a", prefixSegments: ["a", "b"], target: { kind: "module", file: "a/b.py", isPackage: false, rootKind: "script-folder" } }),
      expect.objectContaining({ boundName: "c", prefixSegments: ["c"], target: { kind: "module", file: "a/b.py", isPackage: false, rootKind: "script-folder" } }),
    ]));
  });

  it("resolves multi-hop initializer re-exports and stops a cycle", () => {
    const files = {
      "pkg/__init__.py": "", "pkg/primitives/__init__.py": "", "pkg/primitives/cues.py": "",
    };
    const root = extracted("pkg/__init__.py", [from("primitives", "binding_trial", { dots: 1 })], [binding("binding_trial", "import")]);
    const primitives = extracted("pkg/primitives/__init__.py", [from("cues", "binding_trial", { dots: 1 })], [binding("binding_trial", "import")]);
    const cues = extracted("pkg/primitives/cues.py", [], [binding("binding_trial", "def")]);
    const output = resolve(files, [root, primitives, cues], [declaration("pkg/primitives/cues.py", "binding_trial")]);
    expect(output.resolvedImports.get("pkg/__init__.py")?.resolveModuleMember("pkg/__init__.py", "binding_trial"))
      .toMatchObject({ outcome: "resolved", targetFile: "pkg/primitives/cues.py", targetName: "binding_trial" });

    const cycleFiles = { "a/__init__.py": "", "b/__init__.py": "" };
    const a = extracted("a/__init__.py", [from("b", "token", { dots: 2 })], [binding("token", "import")]);
    const b = extracted("b/__init__.py", [from("a", "token", { dots: 2 })], [binding("token", "import")]);
    expect(resolve(cycleFiles, [a, b]).resolvedImports.get("a/__init__.py")?.resolveModuleMember("a/__init__.py", "token"))
      .toMatchObject({ outcome: "failed", reason: "unresolved", detail: expect.stringContaining("cycle") });
  });

  it("refuses a module present in two configured roots", () => {
    const files = { "pkg/mod.py": "", "src/pkg/mod.py": "" };
    expect(resolvePythonModulePath(0, "pkg.mod", "main.py", files, discoverPythonRoots(files)))
      .toMatchObject({ kind: "ambiguous", candidateCount: 2 });
  });

  it("deduplicates names that import the same package module", () => {
    const files = { "main.py": "", "pkg/__init__.py": "" };
    const packageFacts = extracted("pkg/__init__.py", [], [binding("x", "def"), binding("y", "def", { line: 2 })]);
    const output = resolve(files, [extracted("main.py", [from("pkg", "x"), from("pkg", "y")]), packageFacts], [
      declaration("pkg/__init__.py", "x"), declaration("pkg/__init__.py", "y", 2),
    ]);
    expect(output.relations).toHaveLength(1);
    expect(output.relations[0]).toMatchObject({ kind: "imports", to: moduleFact("pkg/__init__.py").id, attrs: { names: ["x", "y"] } });
  });

  it("keeps sibling submodule imports on one site as separate relations", () => {
    const files = { "pkg/__init__.py": "", "pkg/a.py": "", "pkg/b.py": "", "pkg/main.py": "" };
    const output = resolve(files, [extracted("pkg/main.py", [
      from("", "a", { dots: 1 }), from("", "b", { dots: 1 }),
    ]), extracted("pkg/__init__.py")]);
    expect(output.relations.map(({ from: site, to }) => [site, to])).toEqual([
      [output.relations[0]?.from, moduleFact("pkg/a.py").id], [output.relations[0]?.from, moduleFact("pkg/b.py").id],
    ]);
    expect(new Set(output.relations.map(({ from: site }) => site)).size).toBe(1);
  });

  it("refuses a package name that is both an initializer symbol and a submodule", () => {
    const files = { "main.py": "", "pkg/__init__.py": "", "pkg/name.py": "" };
    const packageFacts = extracted("pkg/__init__.py", [], [binding("name", "def")]);
    const output = resolve(files, [extracted("main.py", [from("pkg", "name")]), packageFacts], [declaration("pkg/__init__.py", "name")]);
    expect(output.resolvedImports.get("main.py")?.bindings).toEqual([
      expect.objectContaining({ kind: "ambiguous", boundName: "name", candidateCount: 2 }),
    ]);
    expect(output.relations[0]).toMatchObject({ resolved: false, attrs: { reason: "ambiguous" } });
  });

  it("reports an out-of-root path while preserving unresolved external imports", () => {
    const files = { "main.py": "", "tools/architecture_check/rules.py": "" };
    const output = resolve(files, [extracted("main.py", [from("rules", "check"), from("vendor", "api")])]);
    expect(findOutOfRootHint("rules", files, [""])).toBe("tools/architecture_check/rules.py");
    expect(findOutOfRootHint("rules", { "vendor/rules/loader.py": "" }, [""])).toBe("vendor/rules/loader.py");
    expect(output.relations).toEqual(expect.arrayContaining([
      expect.objectContaining({ resolved: false, attrs: expect.objectContaining({ reason: "unresolved", detail: expect.stringContaining("tools/architecture_check/rules.py") }) }),
      expect.objectContaining({ resolved: true, external: true, toText: "vendor" }),
    ]));
  });

  it("refuses re-exported names shadowed by a star import", () => {
    const file = "pkg/__init__.py";
    const output = resolve({ [file]: "" }, [extracted(file, [], [binding("name", "def", { order: 0 })], 1)], [declaration(file, "name")]);
    expect(output.resolvedImports.get(file)?.resolveModuleMember(file, "name"))
      .toMatchObject({ outcome: "failed", reason: "star-import" });
  });

  it("refuses conditional initializer imports", () => {
    const file = "pkg/__init__.py";
    const output = resolve({ [file]: "" }, [extracted(file, [from("other", "name", { conditional: true })], [binding("name", "import", { conditional: true })])]);
    expect(output.resolvedImports.get(file)?.resolveModuleMember(file, "name"))
      .toMatchObject({ outcome: "failed", reason: "conditional-import" });
  });

  it("refuses initializer names rebound after a declaration", () => {
    const file = "pkg/__init__.py";
    const output = resolve({ [file]: "" }, [extracted(file, [], [binding("name", "def"), binding("name", "assign", { order: 1 })])], [declaration(file, "name")]);
    expect(output.resolvedImports.get(file)?.resolveModuleMember(file, "name"))
      .toMatchObject({ outcome: "failed", reason: "reassigned" });
  });

  it("refuses initializer names bound by both a declaration and an import", () => {
    const file = "pkg/__init__.py";
    const output = resolve({ [file]: "" }, [extracted(file, [from("other", "name")], [
      binding("name", "def"), binding("name", "import", { order: 1 }),
    ])], [declaration(file, "name")]);
    expect(output.resolvedImports.get(file)?.resolveModuleMember(file, "name"))
      .toMatchObject({ outcome: "failed", reason: "ambiguous" });
  });
});
