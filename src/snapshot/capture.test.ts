import { describe, expect, it } from "@jest/globals";

import { captureTier, planCapture } from "./capture";

describe("capture selection", () => {
  it("applies the predicate before promoting manifests", () => {
    expect(planCapture([{ path: "coverage/package.json", size: 100 }], {
      capture: () => false, maxFileBytes: 10, strict: true,
    })).toEqual({ read: new Set(), skipped: [{ kind: "file", path: "coverage/package.json", reason: "not-selected", size: 100 }] });
  });

  it("evaluates required, capture, and queried once per candidate before manifest promotion", () => {
    const calls: string[] = [];
    const track = (name: string, match: (filePath: string) => boolean) => (filePath: string) => {
      calls.push(`${name}:${filePath}`);
      return match(filePath);
    };
    expect(captureTier("reports/package.json", {
      capture: track("capture", (filePath) => !filePath.startsWith("reports/")),
      queried: track("queried", () => false),
      required: track("required", () => false),
    })).toBe(3);
    expect(calls).toEqual([
      "required:reports/package.json",
      "capture:reports/package.json",
      "queried:reports/package.json",
    ]);
    expect(captureTier("sub/package.json", {
      capture: () => false,
      queried: (filePath) => filePath === "sub/package.json",
    })).toBe(0);
  });

  it("composes a custom capture predicate with default binary exclusions so binaries never take text budget", () => {
    expect(planCapture([
      { path: "src/assets/sprite.png", size: 1024 },
      { path: "src/entry.ts", size: 24 },
      { path: "dist/bundle.js", size: 24 },
    ], {
      capture: (filePath) => !filePath.startsWith("dist/"),
      maxFileBytes: 100,
      maxTotalBytes: 100,
      strict: true,
    })).toEqual({
      read: new Set(["src/entry.ts"]),
      skipped: [
        { kind: "file", path: "src/assets/sprite.png", reason: "not-selected", size: 1024 },
        { kind: "file", path: "dist/bundle.js", reason: "not-selected", size: 24 },
      ],
    });
  });
});
