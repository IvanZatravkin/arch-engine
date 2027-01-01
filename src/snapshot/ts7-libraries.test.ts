import { expect, it, jest } from "@jest/globals";
import fs from "node:fs";
import { loadTs7Libraries } from "./ts7-libraries";

it("keys pinned compiler declarations and exposes only their virtual paths", () => {
  const { defaultLibPath, libraries, identity } = loadTs7Libraries();
  expect(defaultLibPath).toBe("/__arch_engine_ts7__/lib/lib.d.ts");
  expect(libraries.get(defaultLibPath)).toContain("reference lib=");
  expect(libraries.get("/__arch_engine_ts7__/lib/lib.es5.d.ts")).toContain("interface Array<T>");
  expect([...libraries.keys()].every(file => file.startsWith("/__arch_engine_ts7__/lib/") && file.endsWith(".d.ts"))).toBe(true);
  expect(identity).toContain(`typescript/7.1.2:@typescript/typescript-${process.platform}-${process.arch}/7.1.2`);
  expect(identity).toMatch(/:sha256\/[a-f0-9]{64}$/);
});

it("keeps library mounts independent between captures", () => {
  const first = loadTs7Libraries();
  const second = loadTs7Libraries();
  expect(first.libraries).not.toBe(second.libraries);
  expect(first.identity).toBe(second.identity);
});

const loaderWith = (overrides: object): typeof loadTs7Libraries => {
  let loader!: typeof loadTs7Libraries;
  try {
    jest.isolateModules(() => {
      jest.doMock("node:fs", () => ({ ...fs, ...overrides }));
      loader = (require("./ts7-libraries") as typeof import("./ts7-libraries")).loadTs7Libraries;
    });
  } finally {
    jest.dontMock("node:fs");
  }
  return loader;
};

it("disables producer identity when the executable cannot be read", () => {
  const load = loaderWith({
    readFileSync: (file: string, encoding?: BufferEncoding) => {
      if (/[/\\]tsc(?:\.exe)?$/.test(file)) throw new Error("Permission denied");
      return fs.readFileSync(file, encoding);
    },
  });
  const { libraries, defaultLibPath, identity } = load();
  expect(libraries.has(defaultLibPath)).toBe(true);
  expect(identity).toBeUndefined();
});

it("identifies the optional package needed when the binary is absent", () => {
  const load = loaderWith({ statSync: () => { throw new Error("Missing executable"); } });
  expect(load).toThrow(`@typescript/typescript-${process.platform}-${process.arch}@7.1.2`);
});
