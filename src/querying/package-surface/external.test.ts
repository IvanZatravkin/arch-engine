import path from "node:path";

import { describe, expect, it } from "@jest/globals";

import { withArchitectureFixture } from "../../testing";
import { createPackageSurfaceQuery } from "./index";

describe("external package declarations", () => {
  it("marks owners in node_modules and outside the root without installed dependency types", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({ exports: { ".": "./index.ts" } }),
      "node_modules/external-types/index.d.ts": "export interface External {}",
      "src/index.ts": "export { External } from '../node_modules/external-types/index'; " +
        "export { Outside } from '../../external-types/index';",
    }, (context) => {
      context.project.createSourceFile(path.join(context.rootDirectory, "..", "external-types/index.d.ts"),
        "export interface Outside {}", { overwrite: true });
      const [facts] = createPackageSurfaceQuery({ authoredRoot: "src" }).collect(context);
      expect(facts.declarations.map(({ name, external }) => ({ name, external }))).toEqual([
        { name: "Outside", external: true }, { name: "External", external: true },
      ]);
    });
  });
});
