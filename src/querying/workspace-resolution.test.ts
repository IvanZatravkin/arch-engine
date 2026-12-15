import { describe, expect, it } from "@jest/globals";
import path from "node:path";

import { Node, Project, SyntaxKind, ts } from "ts-morph";

import type { Limit } from "../engine/schema";
import { snapshotFromFiles, SnapshotFileSystem } from "../snapshot";
import { snapshotFileSystemHost } from "./snapshot-host";
import { createCapturedResolver, moduleResolutionHost, resolveModuleTarget, workspaceResolutionHost } from "./source-resolution";

describe("workspace module resolution", () => {
  it("unifies checker and site resolution with conditions, mode, package imports/exports, and output remap", () => {
    const snapshot = snapshotFromFiles({
      "package.json": JSON.stringify({ workspaces: ["packages/*"] }),
      "packages/ui/package.json": JSON.stringify({
        name: "@fixture/ui",
        exports: { ".": { import: "./out/esm.mjs", require: "./out/cjs.cjs" } },
        imports: { "#internal": { import: "./out/esm.mjs", require: "./out/cjs.cjs" } },
      }),
      "packages/ui/tsconfig.json": JSON.stringify({
        compilerOptions: { module: "NodeNext", moduleResolution: "NodeNext", rootDir: "./src", outDir: "./out" },
      }),
      "packages/ui/src/esm.mts": "export const branch = \"esm\";",
      "packages/ui/src/cjs.cts": "export const branch = \"cjs\";",
      "packages/ui/src/local.mts": "import { branch } from \"#internal\"; export const internalEsm = branch;",
      "app.mts": "import { branch } from \"@fixture/ui\"; export const esm = branch; declare module \"@fixture/ui\" { export const extra: string; }",
      "app.cts": "import Common = require(\"@fixture/ui\"); export const cjs = Common.branch;",
    });
    const files = new SnapshotFileSystem(snapshot);
    const membership = { members: new Map([["@fixture/ui", "packages/ui"]]), ambiguous: new Set<string>(), inputErrors: [] };
    const alignmentFailures: string[] = [];
    const project = new Project({
      compilerOptions: { module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, strict: true },
      fileSystem: snapshotFileSystemHost(files),
      resolutionHost: (host) => workspaceResolutionHost(files, host, (importer) => alignmentFailures.push(importer), membership),
      skipAddingFilesFromTsConfig: true,
    });
    const esm = project.addSourceFileAtPath(files.absolute("app.mts"));
    const cjs = project.addSourceFileAtPath(files.absolute("app.cts"));
    const internal = project.addSourceFileAtPath(files.absolute("packages/ui/src/local.mts"));
    const resolver = createCapturedResolver(project, membership, files.provenance.limits);
    const esmModule = esm.getImportDeclarations()[0]!.getModuleSpecifier();
    const cjsModule = cjs.getStatements()[0]!.asKindOrThrow(SyntaxKind.ImportEqualsDeclaration).getModuleReference()
      .asKindOrThrow(SyntaxKind.ExternalModuleReference).getExpressionOrThrow().asKindOrThrow(SyntaxKind.StringLiteral);
    const internalModule = internal.getImportDeclarations()[0]!.getModuleSpecifier();
    const options = project.getCompilerOptions();

    const resolvedModule = (literal: Node): string | undefined => {
      const declarations = project.getTypeChecker().getSymbolAtLocation(literal)?.getDeclarations();
      return declarations?.[0]?.getSourceFile().getFilePath();
    };
    const checkerEsm = resolvedModule(esmModule);
    const checkerCjs = resolvedModule(cjsModule);
    const checkerInternal = resolvedModule(internalModule);
    const siteEsm = resolver.resolveSpecifier(esmModule.compilerNode, esm.compilerNode);
    const siteCjs = resolver.resolveSpecifier(cjsModule.compilerNode, cjs.compilerNode);
    const siteInternal = resolver.resolveSpecifier(internalModule.compilerNode, internal.compilerNode);
    const augmentation = resolver.resolveSpecifier("@fixture/ui", esm.compilerNode, ts.ModuleKind.ESNext);
    const queryEsm = resolveModuleTarget({
      compilerOptions: options, declaredPackages: new Set(), files, importer: esm.compilerNode,
      membership, rootDirectory: files.root, specifier: esmModule.compilerNode,
    });
    const queryCjs = resolveModuleTarget({
      compilerOptions: options, declaredPackages: new Set(), files, importer: cjs.compilerNode,
      membership, rootDirectory: files.root, specifier: cjsModule.compilerNode,
    });

    expect(esm.getVariableDeclarationOrThrow("esm").getType().getText()).toBe("\"esm\"");
    expect(cjs.getVariableDeclarationOrThrow("cjs").getType().getText()).toBe("\"cjs\"");
    expect(internal.getVariableDeclarationOrThrow("internalEsm").getType().getText()).toBe("\"esm\"");
    expect(checkerEsm).toBe(path.join(files.root, "packages/ui/src/esm.mts"));
    expect(checkerCjs).toBe(path.join(files.root, "packages/ui/src/cjs.cts"));
    expect(checkerInternal).toBe(path.join(files.root, "packages/ui/src/esm.mts"));
    expect(siteEsm?.resolvedFileName).toBe(checkerEsm);
    expect(siteCjs?.resolvedFileName).toBe(checkerCjs);
    expect(siteInternal?.resolvedFileName).toBe(checkerInternal);
    expect(augmentation?.resolvedFileName).toBe(checkerEsm);
    expect(queryEsm).toBe(checkerEsm);
    expect(queryCjs).toBe(checkerCjs);
    expect(alignmentFailures).toEqual([]);
    expect(resolver.alignmentLimits).toEqual([]);
  });

  it("aborts per-usage mode association and emits a scoped limit on resolveModuleNames alignment mismatch", () => {
    const files = new SnapshotFileSystem(snapshotFromFiles({
      "package.json": "{}",
      "src/app.ts": "import \"./first\"; import \"./second\";",
    }));
    const limits: Limit[] = [];
    const project = new Project({
      compilerOptions: { moduleResolution: ts.ModuleResolutionKind.NodeNext },
      fileSystem: snapshotFileSystemHost(files),
      skipAddingFilesFromTsConfig: true,
    });
    const source = project.addSourceFileAtPath(files.absolute("src/app.ts"));
    const resolver = createCapturedResolver(project, new Map(), limits);

    const reusedMismatch = resolver.resolutionHost.resolveModuleNames?.(
      ["./second"], files.absolute("src/app.ts"), ["./first"], undefined, project.getCompilerOptions(), source.compilerNode,
    );
    const undefinedSourceMismatch = resolver.resolutionHost.resolveModuleNames?.(
      ["./first", "./second"], files.absolute("src/app.ts"), undefined, undefined, project.getCompilerOptions(), undefined,
    );
    const specifierMismatch = resolver.resolutionHost.resolveModuleNames?.(
      ["./second", "./first"], files.absolute("src/app.ts"), undefined, undefined, project.getCompilerOptions(), source.compilerNode,
    );

    expect(reusedMismatch).toEqual([undefined]);
    expect(undefinedSourceMismatch).toEqual([undefined, undefined]);
    expect(specifierMismatch).toEqual([undefined, undefined]);
    expect(limits).toHaveLength(3);
    expect(resolver.alignmentLimits).toEqual(limits);
    expect(limits[0]).toMatchObject({ kind: "not-collected", location: { file: "src/app.ts" }, provider: "typescript" });

    const legacyCalls: string[][] = [];
    const host = workspaceResolutionHost(files, moduleResolutionHost(files), (_importer, names) => {
      legacyCalls.push([...names]);
    });
    expect(host.resolveModuleNames?.(["./second"], files.absolute("src/app.ts"), ["./first"], undefined,
      { moduleResolution: ts.ModuleResolutionKind.NodeNext }, undefined)).toEqual([undefined]);
    expect(legacyCalls).toEqual([["./second"]]);

    const shortHostCalls: string[] = [];
    const shortHost = workspaceResolutionHost(
      files,
      { ...moduleResolutionHost(files), resolveModuleNames: () => [{ resolvedFileName: files.absolute("src/first.ts") }] },
      (importer) => shortHostCalls.push(importer),
    );
    expect(shortHost.resolveModuleNames?.(["./first", "./second"], files.absolute("src/app.ts"), undefined, undefined,
      project.getCompilerOptions(), source.compilerNode)).toEqual([undefined, undefined]);
    expect(shortHostCalls).toEqual([files.absolute("src/app.ts")]);
  });

  it("preserves ambient module exclusion and feeds ambient/augmentation names through the resolver policy", () => {
    const files = new SnapshotFileSystem(snapshotFromFiles({
      "package.json": JSON.stringify({ workspaces: ["packages/*"] }),
      "packages/ui/package.json": JSON.stringify({ name: "@fixture/ui", exports: { ".": "./src/index.ts" } }),
      "packages/ui/src/index.ts": "export const value = 1;",
      "src/ambient.d.ts": "declare module \"ambient-only\" { export const x: number; }\nimport \"ambient-only\";\nimport \"@fixture/ui\";",
    }));
    const membership = { members: new Map([["@fixture/ui", "packages/ui"]]) };
    const limits: Limit[] = [];
    const project = new Project({
      compilerOptions: { module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext },
      fileSystem: snapshotFileSystemHost(files),
      skipAddingFilesFromTsConfig: true,
    });
    const ambientSource = project.addSourceFileAtPath(files.absolute("src/ambient.d.ts"));
    const resolver = createCapturedResolver(project, membership, limits);

    const result = resolver.resolutionHost.resolveModuleNames?.(
      ["@fixture/ui"], files.absolute("src/ambient.d.ts"), undefined, undefined,
      project.getCompilerOptions(), ambientSource.compilerNode,
    );
    expect(result?.[0]?.resolvedFileName).toBe(files.absolute("packages/ui/src/index.ts"));
    expect(resolver.resolveSpecifier("ambient-only", ambientSource.compilerNode)).toBeUndefined();
    expect(limits).toEqual([]);
  });

  it("leaves duplicate workspace identities unresolved, skips resource-query fallback, and supports main-entry remap", () => {
    const files = new SnapshotFileSystem(snapshotFromFiles({
      "package.json": JSON.stringify({ workspaces: ["packages/*"] }),
      "packages/one/package.json": JSON.stringify({
        name: "shared",
        exports: { ".": { custom: "./src/custom.ts", default: "./src/index.ts" } },
      }),
      "packages/one/src/index.ts": "export const value = 1;",
      "packages/one/src/custom.ts": "export const value = 2;",
      "packages/legacy/package.json": JSON.stringify({ name: "legacy", main: "./out/index.js" }),
      "packages/legacy/tsconfig.json": JSON.stringify({ compilerOptions: { rootDir: "./src", outDir: "./out" } }),
      "packages/legacy/src/index.ts": "export const legacy = 1;",
      "consumer.ts": "import \"shared\"; import \"shared?raw\"; import \"ambiguous\"; import \"legacy\";",
    }));
    const membership = {
      ambiguous: new Set(["ambiguous"]),
      members: new Map<string, readonly string[]>([
        ["shared", ["packages/one"]],
        ["legacy", ["packages/legacy"]],
        ["ambiguous", ["packages/one", "packages/two"]],
      ]),
    };
    const project = new Project({
      compilerOptions: { customConditions: ["custom"], module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext },
      fileSystem: snapshotFileSystemHost(files),
      skipAddingFilesFromTsConfig: true,
    });
    const source = project.addSourceFileAtPath(files.absolute("consumer.ts"));
    const resolver = createCapturedResolver(project, membership);
    const specifiers = source.getImportDeclarations().map((declaration) => declaration.getModuleSpecifier());

    expect(resolver.resolveSpecifier(specifiers[0]!.compilerNode, source.compilerNode)?.resolvedFileName)
      .toBe(files.absolute("packages/one/src/custom.ts"));
    expect(resolver.resolveSpecifier(specifiers[1]!.compilerNode, source.compilerNode)).toBeUndefined();
    expect(resolver.resolveSpecifier(specifiers[2]!.compilerNode, source.compilerNode)).toBeNull();
    expect(resolver.resolveSpecifier(specifiers[3]!.compilerNode, source.compilerNode)?.resolvedFileName)
      .toBe(files.absolute("packages/legacy/src/index.ts"));
    expect(resolveModuleTarget({
      compilerOptions: project.getCompilerOptions(), declaredPackages: new Set(), files,
      importer: source.compilerNode, membership, rootDirectory: files.root, specifier: specifiers[2]!.compilerNode,
    })).toBeNull();
  });
});
