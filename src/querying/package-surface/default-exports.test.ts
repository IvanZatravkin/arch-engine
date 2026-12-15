import { describe, expect, it } from "@jest/globals";

import { withArchitectureFixture } from "../../testing";
import { createPackageSurfaceQuery } from ".";

describe("package surface default exports", () => {
  it("classifies function expressions and value assignments at the top level", () => {
    withArchitectureFixture({
      "package.json": JSON.stringify({ exports: { "./arrow": "./arrow.ts", "./value": "./value.ts" } }),
      "src/arrow.ts": "export default () => 42;",
      "src/value.ts": "const value = 42; export default value;",
    }, (context) => {
      const [facts] = createPackageSurfaceQuery({ authoredRoot: "src" }).collect(context);
      const arrow = facts?.declarations.find(({ aliases }) => aliases.some(({ subpath }) => subpath === "./arrow"));
      const value = facts?.declarations.find(({ aliases }) => aliases.some(({ subpath }) => subpath === "./value"));
      expect(arrow?.kind).toBe("function");
      expect(value?.kind).toBe("variable");
    });
  });
});
