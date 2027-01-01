import { describe, expect, it } from "@jest/globals";

import { resolvePythonCalls } from "./calls";
import { pySpanKey } from "./types";
import type {
  PyBoundImport, PyCallSiteMeta, PyExtractedFile, PyResolvedImportIndex, PyScope, PyScopeBinding,
} from "./types";
import type { Entity } from "../../engine/schema";

const file = "app.py";
const provider = "python";

const scope = (
  id = "module", kind: PyScope["kind"] = "module", bindings: readonly PyScopeBinding[] = [],
  parentId: string | null = null, extra: Partial<PyScope> = {},
): PyScope => ({ bindings, globals: [], id, kind, lastStarImportOrder: -1, nonlocals: [], parentId, ...extra });

const binding = (
  name: string, kind: PyScopeBinding["kind"], order = 1, extra: Partial<PyScopeBinding> = {},
): PyScopeBinding => ({ conditional: false, kind, name, order, startColumn: 1, startLine: order, ...extra });

const makeCall = (
  text: string,
  calleeKind: PyCallSiteMeta["calleeKind"],
  chain: readonly string[],
  scopeId = "module",
  line = 1,
) => {
  const site = {
    certainty: "syntax" as const,
    id: "site:call:1",
    kind: "site" as const,
    location: { column: 1, endColumn: text.length + 1, endLine: line, file, line },
    name: chain.at(-1),
    provider,
    subkind: "call",
    text,
  };
  const meta: PyCallSiteMeta = {
    calleeKind, chain, scopeId, siteKey: pySpanKey(line, 1, line, text.length + 1), text,
  };
  return { meta, site };
};

const target = (
  name: string,
  line: number,
  subkind: "function" | "class" = "function",
  targetFile = file,
): Entity => ({
  certainty: "syntax", id: "decl:" + targetFile + ":" + name + ":" + line, kind: "declaration",
  location: { column: 1, file: targetFile, line }, name, provider, qualifiedName: name, subkind,
});

const importIndex = (
  bindings: readonly PyBoundImport[] = [],
  resolveModuleMember: PyResolvedImportIndex["resolveModuleMember"] = () => ({
    detail: "member missing", outcome: "failed", reason: "unresolved",
  }),
): PyResolvedImportIndex => ({
  bindings,
  file,
  resolveModuleMember,
  resolveModulePath: () => ({ detail: "module missing", kind: "unresolved" }),
});

const moduleImport = (fileName: string): PyBoundImport => ({
  boundName: "pkg", kind: "module", prefixSegments: ["pkg"], scopeId: "module",
  target: { file: fileName, isPackage: false, kind: "module" },
});

const resolve = (
  call: ReturnType<typeof makeCall>,
  scopes: readonly PyScope[] = [scope()],
  entities: readonly Entity[] = [],
  imports: PyResolvedImportIndex = importIndex(),
  includeMetadata = true,
) => {
  const extracted: PyExtractedFile = {
    calls: includeMetadata ? [call.meta] : [],
    file,
    imports: [],
    scopes,
  };
  return resolvePythonCalls({
    entitiesByFile: new Map([[file, entities]]),
    extractedByFile: new Map([[file, extracted]]),
    provider,
    resolvedImports: new Map([[file, imports]]),
    siteEntitiesByFile: new Map([[file, [call.site]]]),
  })[0]!;
};

describe("Python call resolution", () => {
  it.each([
    { subkind: "function" as const, bindingKind: "def" as const },
    { subkind: "class" as const, bindingKind: "class" as const },
  ])("resolves a same-file $subkind binding to its declaration entity", ({ subkind, bindingKind }) => {
    const declaration = target("run", 2, subkind);
    const relation = resolve(
      makeCall("run()", "bare", ["run"]),
      [scope("module", "module", [binding("run", bindingKind, 2)])],
      [declaration],
    );
    expect(relation).toMatchObject({
      attrs: { targetFile: file, targetName: "run", targetQualifiedName: "run" },
      resolved: true,
      to: declaration.id,
    });
  });

  it("resolves an aliased from-import through its already resolved package re-export", () => {
    const symbol = {
      entityId: "decl:pkg/__init__.py:real_run:4",
      outcome: "resolved" as const,
      qualifiedName: "pkg.real_run",
      targetFile: "pkg/__init__.py",
      targetName: "real_run",
    };
    const imports = importIndex([{
      boundName: "run", kind: "from-symbol", scopeId: "module", symbol,
    }]);
    const relation = resolve(
      makeCall("run()", "bare", ["run"]),
      [scope("module", "module", [binding("run", "import")])],
      [],
      imports,
    );
    expect(relation).toMatchObject({
      attrs: { targetFile: "pkg/__init__.py", targetName: "real_run", targetQualifiedName: "pkg.real_run" },
      resolved: true,
      to: symbol.entityId,
    });
  });

  it.each([
    { text: "mod.fn()", chain: ["mod", "fn"], boundName: "mod", prefixSegments: ["mod"] },
    { text: "a.b.fn()", chain: ["a", "b", "fn"], boundName: "a", prefixSegments: ["a", "b"] },
  ])("resolves module qualified call $text", ({ text, chain, boundName, prefixSegments }) => {
    const symbol = {
      entityId: "decl:lib.py:fn:3", outcome: "resolved" as const, targetFile: "lib.py", targetName: "fn",
    };
    const candidates: PyBoundImport[] = prefixSegments.length > 1 ? [
      { boundName, kind: "module", prefixSegments: ["a"], scopeId: "module", target: { file: "a.py", isPackage: false, kind: "module" } },
      { boundName, kind: "module", prefixSegments, scopeId: "module", target: { file: "lib.py", isPackage: false, kind: "module" } },
    ] : [{
      boundName, kind: "module", prefixSegments, scopeId: "module",
      target: { file: "lib.py", isPackage: false, kind: "module" },
    }];
    const imports = importIndex(candidates, () => symbol);
    const relation = resolve(
      makeCall(text, "attribute", chain),
      [scope("module", "module", [binding(boundName, "import")])],
      [],
      imports,
    );
    expect(relation).toMatchObject({ resolved: true, to: symbol.entityId });
    const directModuleCall = resolve(
      makeCall(boundName + "()", "bare", [boundName]),
      [scope("module", "module", [binding(boundName, "import")])], [], imports,
    );
    expect(directModuleCall).toMatchObject({ attrs: { reason: "unresolved" }, resolved: false });
  });

  it("keeps same-prefix imports ambiguous when their targets differ", () => {
    const imports = importIndex([moduleImport("a.py"), moduleImport("b.py")]);
    expect(resolve(makeCall("pkg.helper()", "attribute", ["pkg", "helper"]),
      [scope("module", "module", [binding("pkg", "import")])], [], imports))
      .toMatchObject({ attrs: { candidateCount: 2, reason: "ambiguous" }, resolved: false });
  });

  it.each(["self", "cls", "obj", "ClassName"])("keeps %s.method calls as dispatch", (receiver) => {
    const relation = resolve(makeCall(receiver + ".method()", "attribute", [receiver, "method"]));
    expect(relation).toMatchObject({ attrs: { reason: "dispatch" }, resolved: false });
  });

  it("resolves nested declarations and imports from their lexical scope", () => {
    const nested = target("helper", 5);
    const nestedCall = resolve(makeCall("helper()", "bare", ["helper"], "fn:4:0", 6), [
      scope(), scope("fn:4:0", "function", [binding("helper", "def", 5)], "module"),
    ], [nested]);
    const symbol = { entityId: "decl:lib.py:run:2", outcome: "resolved" as const, targetFile: "lib.py", targetName: "run" };
    const localImport = resolve(makeCall("run()", "bare", ["run"], "fn:4:0", 6), [
      scope(), scope("fn:4:0", "function", [binding("run", "import")], "module"),
    ], [], importIndex([{ boundName: "run", kind: "from-symbol", scopeId: "fn:4:0", symbol }]));
    expect(nestedCall).toMatchObject({ resolved: true, to: nested.id });
    expect(localImport).toMatchObject({ resolved: true, to: symbol.entityId });
  });

  it("treats a comprehension loop target as local instead of resolving a module function", () => {
    const declaration = target("governs", 1);
    const relation = resolve(
      makeCall("governs(path)", "bare", ["governs"], "comp:2:0", 3),
      [
        scope("module", "module", [binding("governs", "def", 1)]),
        scope("comp:2:0", "comprehension", [binding("governs", "loop", 2)], "module"),
      ],
      [declaration],
    );
    expect(relation).toMatchObject({
      attrs: { detail: "call target is a local variable or parameter", reason: "dynamic" },
      resolved: false,
    });
  });

  it("does not expose a class binding inside a method scope", () => {
    const declaration = target("helper", 2);
    const relation = resolve(
      makeCall("helper()", "bare", ["helper"], "fn:4:4", 5),
      [
        scope("module"),
        scope("class:1:0", "class", [binding("helper", "def", 2)], "module"),
        scope("fn:4:4", "function", [], "class:1:0"),
      ],
      [declaration],
    );
    expect(relation).toMatchObject({ attrs: { reason: "unresolved" }, resolved: false });
  });

  it.each(["handlers[key]()", "foo().bar()"])("refuses dynamic expression %s", (text) => {
    const relation = resolve(makeCall(text, "dynamic", []));
    expect(relation).toMatchObject({
      attrs: { detail: "dynamic call expression cannot be statically resolved", reason: "dynamic" },
      resolved: false,
    });
  });

  it.each(["len", "any"])("resolves builtin %s as external", (name) => {
    const relation = resolve(makeCall(name + "()", "bare", [name]));
    expect(relation).toMatchObject({
      attrs: { reason: "builtin" }, external: true, resolved: true, toText: name,
    });
  });

  it("marks a call through an external module import as external", () => {
    const imports = importIndex([{
      boundName: "pylint", kind: "external", prefixSegments: ["pylint"], scopeId: "module", specifier: "pylint",
    }]);
    const relation = resolve(
      makeCall("pylint.Run()", "attribute", ["pylint", "Run"]),
      [scope("module", "module", [binding("pylint", "import")])],
      [],
      imports,
    );
    expect(relation).toMatchObject({ attrs: { reason: "external" }, external: true, resolved: true });
  });

  it("redirects global and nonlocal lookups to their owning function or module", () => {
    const declaration = target("run", 1);
    const globalCall = resolve(
      makeCall("run()", "bare", ["run"], "fn:2:0", 3),
      [
        scope("module", "module", [binding("run", "def", 1)]),
        scope("fn:2:0", "function", [], "module", { globals: ["run"] }),
      ],
      [declaration],
    );
    const nonlocalCall = resolve(
      makeCall("run()", "bare", ["run"], "fn:4:0", 5),
      [
        scope("module"),
        scope("fn:2:0", "function", [binding("run", "def", 1)], "module"),
        scope("fn:4:0", "function", [], "fn:2:0", { nonlocals: ["run"] }),
      ],
      [declaration],
    );
    expect(globalCall).toMatchObject({ resolved: true, to: declaration.id });
    expect(nonlocalCall).toMatchObject({ resolved: true, to: declaration.id });
  });

  it("returns the required refusal reasons and honors star-import order", () => {
    const call = makeCall("run()", "bare", ["run"]);
    expect(resolve(call, [scope("module", "module", [
      binding("run", "def", 1), binding("run", "def", 2),
    ])]).attrs).toMatchObject({ reason: "ambiguous" });
    expect(resolve(call, [scope("module", "module", [
      binding("run", "def", 1), binding("run", "assign", 2),
    ])]).attrs).toMatchObject({ reason: "reassigned" });
    expect(resolve(call, [scope("module", "module", [
      binding("run", "def", 1, { conditional: true }),
    ])]).attrs).toMatchObject({ reason: "conditional-import" });
    expect(resolve(call).attrs).toMatchObject({ reason: "unresolved" });
    expect(resolve(call, [scope("module", "module", [binding("run", "def", 1)], null, {
      lastStarImportOrder: 2,
    })]).attrs).toMatchObject({ reason: "star-import" });
    const afterStarTarget = target("run", 3);
    expect(resolve(call, [scope("module", "module", [binding("run", "def", 3)], null, {
      lastStarImportOrder: 2,
    })], [afterStarTarget])).toMatchObject({ resolved: true, to: afterStarTarget.id });
    expect(resolve(call, [scope("module", "module", [], null, { lastStarImportOrder: 2 })])
      .attrs).toMatchObject({ reason: "star-import" });
  });

  it("emits an unresolved relation when the call entity has no extracted metadata", () => {
    const relation = resolve(makeCall("run()", "bare", ["run"]), [scope()], [], importIndex(), false);
    expect(relation).toMatchObject({ attrs: { reason: "unresolved" }, resolved: false, toText: "run()" });
    expect(relation.attrs?.calleeName).toBeUndefined();
  });
});
