/** Purpose: Exercise ordered semantic reads and the lifetime boundary of typed collection. */
import { describe, expect, it } from "@jest/globals";
import { ScriptKind } from "typescript7/ast";

import { typescript } from "../engine/typescript";
import { SnapshotFileSystem, snapshotFromFiles } from "../snapshot";
import {
  defineFactKey, requireQuerySession,
  type CompilerNode, type QueryContext, type QuerySession,
} from "./index";
import { hostForSession, withQuerySession } from "./ts7-session";
import { withSyntaxSource } from "./ts7-session-syntax";

const fixture = () => {
  const files = new SnapshotFileSystem(snapshotFromFiles({
    "src/api.ts": "/*😀*/ export function first(value: string) { return value; }",
    "src/main.ts": [
      "import { first as select } from './api';",
      "const result = select('x');",
      "const map = { result };",
      "const mismatch: number = result;",
    ].join("\n"),
  }));
  return {
    files, sourceModules: files.listFiles().map((filePath) => ({ filePath, kind: "production" as const })),
    review: true, supportPaths: [], declarationPaths: [],
  };
};

describe("querying contract v2", () => {
  it.each([false, true])("indexes only participating declarations in mixed inputs with allowJs=%s", (allowJs) => {
    const files = new SnapshotFileSystem(snapshotFromFiles({
      "src/api.ts": "export function typed() {}",
      "src/helper.js": "export function helper() {}",
      "src/view.jsx": "export function view() {}",
      "src/esm.mjs": "export function esm() {}",
      "src/common.cjs": "function common() {}",
    }));
    const sourceModules = files.listFiles().map((filePath) => ({ filePath, kind: "production" as const }));
    withQuerySession({
      files, sourceModules, compilerOptions: { allowJs }, review: false, supportPaths: [], declarationPaths: [],
    }, (session) => {
      const typed = session.sourceFor("src/api.ts")!;
      expect(session.declarationAt(typed.statements[0])?.name).toBe("typed");
      for (const file of ["src/helper.js", "src/view.jsx", "src/esm.mjs", "src/common.cjs"]) {
        const source = session.sourceFor(file);
        if (allowJs) expect(session.declarationAt(source?.statements[0])?.file).toBe(file);
        else expect(source).toBeUndefined();
      }
    });
  });

  it("requires captured bytes even for JavaScript excluded by the compiler", () => {
    const input = fixture();
    expect(() => withQuerySession({
      ...input, review: false, compilerOptions: { allowJs: false },
      sourceModules: [...input.sourceModules, { filePath: "src/missing.js", kind: "production" }],
    }, () => undefined)).toThrow("Captured source unavailable (src/missing.js)");
  });

  it("reuses declarations, types, signatures and diagnostics in request order", () => {
    withQuerySession(fixture(), (session) => {
      const { ast } = session;
      const main = session.sourceFor("src/main.ts")!;
      const api = session.sourceFor("src/api.ts")!;
      const fn = api.statements[0]!;
      if (!ast.isFunctionDeclaration(fn)) throw new Error("Expected a function declaration.");
      const nodes: CompilerNode[] = [];
      const visit = (node: CompilerNode): void => { nodes.push(node); node.forEachChild(visit); };
      visit(main);
      const call = nodes.find(ast.isCallExpression)!;
      const shorthand = nodes.find(ast.isShorthandPropertyAssignment)!;
      const mismatch = nodes.filter(ast.isVariableDeclaration).at(-1)!;
      expect(session.positionOf(fn)).toMatchObject({
        file: "src/api.ts", start: 7, line: 1, column: 8, end: api.text.length,
      });
      expect(session.declarationAt(fn)).toBe(session.declarationAt(fn.name));
      expect(session.declarationAt(fn)?.name).toBe("first");
      expect(session.sourceFor(api.fileName)).toBe(api);
      expect(session.pathOf(main)).toBe("src/main.ts");
      expect(session.relative("../elsewhere")).toBeUndefined();

      const [alias, direct, duplicate] = session.symbols([call.expression, fn.name!, call.expression]);
      expect(alias).toBeDefined();
      expect(duplicate).toBe(alias);
      expect(session.aliases([alias!])[0]?.name).toBe("first");
      expect(direct?.name).toBe("first");
      expect(session.roots([direct!])[0]?.length).toBeGreaterThan(0);
      expect(session.shorthands([shorthand])[0]).toBeDefined();
      expect(session.resolvedSignatures([call])[0]).toBeDefined();
      expect(session.declarationSignatures([fn])[0]).toBeDefined();
      expect(session.formatSignatures([fn])[0]).toContain("value: string");
      expect(session.formatTypes([call, mismatch, call])).toEqual(["string", "number", "string"]);
      const [string, number] = session.types([call, mismatch]);
      expect(session.assignable([[string!, number!], [number!, number!], [string!, number!]])).toEqual([false, true, false]);
      const [errors, clean, repeated] = session.diagnostics([main, api, main]);
      expect(errors?.some(({ code }) => code === 2322)).toBe(true);
      expect(clean).toEqual([]);
      expect(repeated).toBe(errors);
    });
  });

  it("prints inferred and readonly empty tuples as complete function types", () => {
    const files = new SnapshotFileSystem(snapshotFromFiles({
      "src/api.ts": [
        "export function inferred() { const value: [] = []; return value; }",
        "export function identity(value: readonly []) { return value; }",
      ].join("\n"),
    }));
    withQuerySession({
      files, sourceModules: [{ filePath: "src/api.ts", kind: "production" }],
      review: true, supportPaths: [], declarationPaths: [],
    }, (session) => {
      const source = session.sourceFor("src/api.ts")!;
      const [inferred, identity] = session.formatSignatures(source.statements);
      expect(inferred).toMatch(/^\(\)\s*=>\s*\[\]$/u);
      expect(identity).toMatch(/^\(value:\s*readonly \[\]\)\s*=>\s*readonly \[\]$/u);
    });
  });

  it("rejects tree-only access, cross-session handles and reads after collection or failure", () => {
    const input = fixture();
    const context: QueryContext = {
      files: input.files, rootDirectory: input.files.root, layers: [], sourceModules: [], sourceRoots: ["."],
    };
    expect(() => requireQuerySession(context)).toThrow("requires a configured TypeScript project");
    let closed: QuerySession | undefined;
    const previous = withQuerySession(input, (session) => {
      closed = session;
      const source = session.sourceFor("src/api.ts")!;
      const { program } = hostForSession(session);
      const name = program.getSourceFileNames().find((file) => file.endsWith("/lib.es5.d.ts"))!;
      const library = program.getSourceFile(name)!;
      expect(session.isLibrary(library)).toBe(true);
      return { source, library, type: session.types([source.statements[0]!])[0]! };
    });
    expect(() => closed!.sourceFor("src/api.ts")).toThrow("closed");
    expect(() => withQuerySession(input, (session) => {
      closed = session;
      const library = hostForSession(session).program.getSourceFile(previous.library.fileName)!;
      expect(library).not.toBe(previous.library);
      expect(session.isLibrary(library)).toBe(true);
      expect(session.isLibrary(previous.library)).toBe(false);
      expect(() => session.symbols([previous.library.statements[0]!])).toThrow("different query session");
      expect(() => session.diagnostics([previous.library])).toThrow("different query session");
      expect(() => session.symbols([previous.source])).toThrow("different query session");
      expect(() => session.assignable([[previous.type, previous.type]])).toThrow("different query session");
      throw new Error("extension failed");
    })).toThrow("extension failed");
    expect(() => closed!.types([])).toThrow("closed");
  });

  it("keeps one source identity across spread contexts and rejects independent syntax handles", () => {
    const { files } = fixture();
    const key = defineFactKey<string>("collection-identity");
    const { catalog } = typescript({ mode: "review", extensions: [{
      key,
      collect(context) {
        const session = requireQuerySession({ ...context });
        const collection = { ...context.typescript! };
        expect(collection.session).toBe(session);
        expect(context).not.toHaveProperty("project");
        expect(() => requireQuerySession({ ...context, session: { ...session } })).toThrow("closed");
        const source = collection.sourceFor("src/api.ts")!;
        expect(source).toBe(session.sourceFor(files.absolute("src/api.ts")));
        withSyntaxSource(source.text, ScriptKind.TS, (other) => {
          expect(other).not.toBe(source);
          expect(collection.declarationAt(other.statements[0])).toBeUndefined();
        });
        return [collection.declarationAt(source.statements[0])!.name];
      },
    }] }).collect(files);
    expect(catalog.read(key)).toEqual(["first"]);
  });

  it("rejects a thenable before the standalone syntax lease ends", () => {
    expect(() => withSyntaxSource("export {};", ScriptKind.TS, () => ({ then: () => undefined })))
      .toThrow("synchronous callback");
  });
});
