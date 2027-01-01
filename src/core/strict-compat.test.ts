import { describe, expect, it } from "@jest/globals";

import { defineFactKey, requireQuerySession } from "../querying";
import { createSnapshot } from "../snapshot";

import { collectArchitectureFacts } from "./runner";

describe("strict compatibility mode", () => {
  it("treats a not-selected file as selection outside a source-tree query", () => {
    const key = defineFactKey<string[]>("selected-files");
    const model = collectArchitectureFacts(createSnapshot({
      files: {}, label: "selection", source: "memory",
      uncaptured: [{ kind: "file", path: "src/hidden.ts", reason: "not-selected" }],
    }), {
      compat: { strict: true }, layers: [], moduleKind: () => "production", rules: [() => []],
      sourceGlobs: [], sourceRoots: [], queries: [{
        key,
        collect(context) {
          expect(context.session).toBeUndefined();
          expect(() => requireQuerySession(context)).toThrow("requires a configured TypeScript project");
          return [...context.files.listFiles()];
        },
      }],
    });
    expect(model.facts.read(key)).toEqual(["src/hidden.ts"]);
  });
});
