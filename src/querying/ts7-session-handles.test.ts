/** Purpose: Exercise nested native answers, partial handles and lease boundaries. */
import { describe, expect, it } from "@jest/globals";
import { SnapshotFileSystem, snapshotFromFiles } from "../snapshot";
import { hostForSession, registerSessionSymbols, withQuerySession, type QuerySession } from "./ts7-session";
import type { CompilerSymbol } from "./ts7-session-semantics";

const input = () => {
  const files = new SnapshotFileSystem(snapshotFromFiles({
    "src/api.ts": [
      "interface Base { id: number }",
      "export interface Feed extends Base { next: Feed | null; [name: string]: unknown; [id: number]: Feed }",
      "export interface Feed { (value: string): Promise<number>; new(): Base }",
      "export declare const feed: Feed;",
      "export { feed as renamed };",
    ].join("\n"),
    "src/use.ts": "import { renamed as read } from './api'; read('value');",
  }));
  return {
    files, sourceModules: files.listFiles().map((filePath) => ({ filePath, kind: "production" as const })),
    review: true, supportPaths: [], declarationPaths: [],
  };
};

const fixture = (session: QuerySession) => {
  const source = session.sourceFor("src/api.ts")!;
  const [module] = session.moduleSymbols([source]);
  const [exports] = session.exportsOfModules([module!]);
  const symbol = exports.find((item) => item.name === "feed")!;
  const [declaration] = session.valueDeclarations([symbol]);
  const [type] = session.types([declaration!]);
  const [members] = session.typeMembers([type]);
  return { source, exports, symbol, declaration: declaration!, type, members, signature: members.callSignatures[0] };
};

describe("session handle materialization", () => {
  it("preserves merged declarations, nested members, recursive types and carried types at another location", () => {
    withQuerySession(input(), (session) => {
      const { source, exports, symbol, declaration, type, members, signature } = fixture(session);
      const renamed = exports.find((item) => item.name === "renamed")!;
      const [alias] = session.aliases([renamed]);
      expect(session.valueDeclarations([alias!])[0]).toBe(declaration);
      const [specifier] = session.symbolDeclarations([renamed])[0];
      const [local] = session.exportLocalTargets([specifier!]);
      expect(session.valueDeclarations([local!])[0]).toBe(declaration);
      const [group, duplicate] = session.typeGroups([type, type]);
      expect(duplicate).toBe(group);
      expect(group.isObject && !group.isAny && !group.isError).toBe(true);
      const [merged, value, repeated] = session.symbolDeclarations([group.symbol!, symbol, group.symbol!]);
      expect(merged.map((node) => node && session.positionOf(node).line)).toEqual([2, 3]);
      expect(repeated).toBe(merged);
      expect(value[0]).toBe(declaration);

      expect(session.typeGroups(members.bases)[0].symbol?.name).toBe("Base");
      expect(session.typeGroups([members.numberIndex!])[0].symbol?.name).toBe("Feed");
      expect(session.typeGroups([members.stringIndex!])[0].isAny).toBe(false);
      const property = members.properties.find((item) => item.name === "next")!;
      const [location] = session.symbolDeclarations([property])[0];
      const [nullable, again] = session.symbolTypesAt([[property, location!], [property, location!]]);
      expect(again).toBe(nullable);
      const [union] = session.typeGroups([nullable]);
      expect(session.typeGroups(union.constituents).map((item) => item.isObject).sort()).toEqual([false, true]);
      const [nonNull] = session.nonNullableTypes([nullable]);
      expect(session.typeGroups([nonNull])[0].symbol?.name).toBe("Feed");

      const call = session.sourceFor("src/use.ts")!.statements[1];
      if (!session.ast.isExpressionStatement(call)) throw new Error("Expected invocation");
      const [selected] = session.resolvedSignatures([call.expression]);
      const [selectedDeclaration, original] = session.signatureDeclarations([selected!, signature]);
      expect(original).toBeDefined();
      expect(selectedDeclaration).toBe(original);
      const [parts, constructor] = session.signatureParts([signature, members.constructSignatures[0]]);
      expect(session.typeGroups([constructor.returnType])[0].symbol?.name).toBe("Base");
      const [parameter] = parts.parameters;
      const [parameterNode] = session.symbolDeclarations([parameter])[0];
      const [parameterType] = session.symbolTypesAt([[parameter, parameterNode!]]);
      const [awaited] = session.awaitedTypes([parts.returnType]);
      const [promise] = session.typeGroups([parts.returnType]);
      expect(session.assignable([[awaited!, promise.typeArguments[0]]])).toEqual([true]);
      expect(session.formatTypeAt([[awaited!, source], [parameterType, source], [awaited!, source]]))
        .toEqual(["number", "string", "number"]);
    });
  });

  it("keeps a missing handle distinct from no declarations and does not retry a cached miss", () => {
    withQuerySession(input(), (session) => {
      const { symbol, declaration } = fixture(session);
      let reads = 0;
      const missing = {
        sourceFileId: "missing", index: 0,
        resolve: { *gen() { reads++; return undefined; } },
      };
      // Fault injection at the native handle boundary, retaining the real session and its batching.
      const partial: CompilerSymbol = Object.create(symbol, {
        declarations: { value: [missing, symbol.declarations[0], missing] },
        valueDeclaration: { value: missing },
      });
      const empty: CompilerSymbol = Object.create(symbol, { declarations: { value: [] } });
      registerSessionSymbols(session, [partial, empty]);
      const [mixed, none, again] = session.symbolDeclarations([partial, empty, partial]);
      expect(mixed).toHaveLength(3);
      expect(mixed[0]).toBeUndefined();
      expect(mixed[1]).toBe(declaration);
      expect(mixed[2]).toBeUndefined();
      expect(none).toEqual([]);
      expect(again).toBe(mixed);
      expect(session.valueDeclarations([partial])).toStrictEqual([undefined]);
      expect(reads).toBe(1);
    });
  });

  it("rejects foreign, copied and expired session values even after reads have been cached", () => {
    const capture = input();
    const saved = withQuerySession(capture, (session) => {
      const result = fixture(session);
      session.symbolDeclarations([result.symbol]);
      expect(() => hostForSession({ ...session })).toThrow("closed");
      return { ...result, read: session.symbolDeclarations };
    });
    expect(() => saved.read([saved.symbol])).toThrow("closed");
    expect(() => saved.read([])).toThrow("closed");
    let savedQuery: QuerySession["typeGroups"] | undefined;
    expect(() => withQuerySession(capture, (session) => {
      const live = fixture(session);
      expect(() => session.valueDeclarations([saved.symbol])).toThrow("different query session");
      expect(() => session.symbolDeclarations([Object.assign({}, live.symbol)])).toThrow("different query session");
      expect(() => session.signatureParts([saved.signature])).toThrow("different query session");
      expect(() => session.typeMembers([saved.type])).toThrow("different query session");
      expect(() => session.formatTypeAt([[live.type, saved.source]])).toThrow("different query session");
      expect(() => session.symbolTypesAt([[saved.symbol, live.source]])).toThrow("different query session");
      savedQuery = session.typeGroups;
      return { then() {} };
    })).toThrow("synchronous");
    expect(() => savedQuery!([])).toThrow("closed");
  });
});
