import { describe, expect, it } from "@jest/globals";

import { SnapshotFileSystem, snapshotFromFiles } from "../../snapshot";
import { withArchitectureFixture } from "../../testing";
import { withQuerySession } from "../ts7-session";
import { createPackageSurfaceQuery } from "./index";

describe("external package declarations", () => {
  it("marks owners in node_modules and outside the root without installed dependency types", () => {
    const files = new SnapshotFileSystem(snapshotFromFiles({
      "pkg/package.json": JSON.stringify({ exports: { ".": "./index.ts" } }),
      "pkg/node_modules/external-types/index.d.ts": "export interface External {}",
      "external-types/index.d.ts": "export interface Outside {}",
      "pkg/src/index.ts": "export { External } from '../node_modules/external-types/index'; " +
        "export { Outside } from '../../external-types/index'; export { Escape } from '../../../absent';",
    }));
    const sourceModules = [{ filePath: "pkg/src/index.ts", kind: "production" }] as const;
    const supportPaths = ["pkg/node_modules/external-types/index.d.ts", "external-types/index.d.ts"];
    withQuerySession({ files, sourceModules, review: true, supportPaths, declarationPaths: [] }, (session) => {
      const query = createPackageSurfaceQuery({ manifestPath: "pkg/package.json", authoredRoot: "src" });
      const [facts] = query.collect({
        files, sourceModules, session, layers: [], rootDirectory: files.absolute("pkg"), sourceRoots: ["src"],
      });
      expect(files.provenance.dependencyTypes).toBe("off");
      expect(facts.declarations.map(({ name, external }) => ({ name, external }))).toEqual([
        { name: "Outside", external: true }, { name: "External", external: true },
      ]);
      expect(facts.entries[0].incomplete).toEqual(["Escape resolves to no declaration"]);
    });
  });

  it("keeps installed exports external and records the logical dependency path", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({ exports: "./index.ts" }),
      "node_modules/example/package.json": JSON.stringify({ name: "example", types: "index.d.ts" }),
      "node_modules/example/index.d.ts": "export interface Installed {}",
      "src/index.ts": "export { Installed } from 'example';",
    }, (context) => {
      const [facts] = createPackageSurfaceQuery({ authoredRoot: "src" }).collect(context);
      expect(context.files.provenance.dependencyTypes).toBe("installed");
      expect(facts.declarations).toEqual([expect.objectContaining({
        external: true, filePath: "node_modules/example/index.d.ts", name: "Installed",
      })]);
      expect(facts.entries[0].incomplete).toBeUndefined();
    });
  });
});
