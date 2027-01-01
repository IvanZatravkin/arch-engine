import { describe, expect, it } from "@jest/globals";

import { openEngine, typescript } from "../engine";
import { sourceTreeFactsKey, type ReviewSourceTree } from "../querying";
import { snapshotFromFiles } from "../snapshot";

import {
  OWNERS_END,
  OWNERS_START,
  emitEslintOwnersConfig,
  eslintOwnersConfig,
  governedFolders,
  parseOwnersManifest,
  removeOwnersSection,
  renderOwnersSection,
  scopedBypassFindings,
  syncArchLensDocument,
  testOnlyExportFindings,
  verifyOwners,
  type OwnerFacts,
} from "./index";

const baseManifestJson = JSON.stringify({
  version: 1,
  owners: [
    {
      id: "resolve-target",
      intent: "Resolve a target declaration safely",
      scope: ["src/area/*.ts"],
      owner: { file: "src/area/owner.ts", export: "resolveTarget" },
      replaces: ["session.aliases"],
      allowlist: [{ file: "src/area/allowed.ts", reason: "Primes raw aliases." }],
      why: "Ambiguous origins must fail closed through one resolver.",
    },
  ],
});

const collectFacts = (files: Readonly<Record<string, string>>): OwnerFacts => {
  const snapshot = snapshotFromFiles({
    "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", strict: true } }),
    ...files,
  });
  const engine = openEngine(snapshot, {
    cache: false,
    providers: [typescript({ mode: "review", includeSymbolRelations: true, tsconfig: "tsconfig.json" })],
  });
  const tree = engine.facts(sourceTreeFactsKey)[0] as ReviewSourceTree | undefined;
  return { evidence: tree?.typescriptEvidence, presentFiles: Object.keys(snapshot.files), uncaptured: snapshot.uncaptured };
};

describe("parseOwnersManifest", () => {
  it("parses valid declarations and rejects duplicate ids or empty replaces", () => {
    const manifest = parseOwnersManifest(baseManifestJson);
    expect(manifest.owners).toHaveLength(1);
    expect(governedFolders(manifest)).toEqual(["src/area"]);
    expect(() => parseOwnersManifest(JSON.stringify({ version: 2, owners: [] }))).toThrow(/version: 1/u);
    expect(() => parseOwnersManifest(JSON.stringify({
      version: 1,
      owners: [manifest.owners[0], manifest.owners[0]],
    }))).toThrow(/duplicate owner id/u);
    expect(() => parseOwnersManifest(JSON.stringify({
      version: 1,
      owners: [{ ...manifest.owners[0], replaces: [] }],
    }))).toThrow(/replaces/u);
  });
});

describe("verifyOwners", () => {
  it("ignores block-comment exports, keeps full signatures, binds imported callers, and rejects same-named locals and dist files", () => {
    const manifest = parseOwnersManifest(JSON.stringify({
      version: 1,
      owners: [
        ...parseOwnersManifest(baseManifestJson).owners,
        {
          id: "name-node",
          intent: "Read declaration name node",
          scope: ["src/area/*.ts"],
          owner: { file: "src/area/owner.ts", export: "nameNode" },
          replaces: ["session.aliases"],
          allowlist: [{ file: "src/area/allowed.ts", reason: "Primes raw aliases." }],
          why: "One helper extracts node names.",
        },
      ],
    }));
    const facts = collectFacts({
      "src/area/owner.ts": [
        "export interface Session { aliases(ids: string[]): string[]; }",
        "/* export function resolveTarget() { return { x: 0 }; } */",
        "export function resolveTarget(node: string): { x: number } {",
        "  return { x: node.length };",
        "}",
        "export const nameNode = (node: { name?: string }): string | undefined => node.name;",
      ].join("\n"),
      "src/area/allowed.ts": "import type { Session } from './owner'; export const prime = (session: Session) => session.aliases([]);\n",
      "src/area/aaa-local.ts": "function resolveTarget() { return { x: 1 }; }\nexport const fake = resolveTarget();\n",
      "dist/area/compiled.ts": "import { resolveTarget } from '../../src/area/owner'; export const built = resolveTarget('d');\n",
      "src/area/caller.ts": "import { resolveTarget, nameNode } from './owner';\nexport const a = resolveTarget('x');\nexport const b = nameNode({ name: 'y' });\n",
      "src/area/caller.test.ts": "import { resolveTarget } from './owner'; resolveTarget('t');\n",
    });
    const [target, nameHelper] = verifyOwners(facts, manifest);
    expect(target?.status).toBe("ok");
    expect(target?.issues).toEqual([]);
    expect(target?.signature).toContain("{ x: number");
    expect(target?.example).toEqual({ file: "src/area/caller.ts", line: 2 });
    expect(nameHelper?.status).toBe("ok");
    expect(nameHelper?.signature).toContain("string | undefined");
    expect(nameHelper?.example).toEqual({ file: "src/area/caller.ts", line: 3 });
  });

  it("reports missing exports, ambiguous exports, unresolved facts, and stale allowlist entries without guessing", () => {
    const manifest = parseOwnersManifest(baseManifestJson);
    const [missing] = verifyOwners(collectFacts({
      "src/area/owner.ts": "/* export function resolveTarget() {} */\nexport const other = 1;\n",
      "src/area/allowed.ts": "export const clean = 1;\n",
    }), manifest);
    expect(missing?.status).toBe("missing");
    expect(missing?.issues.map(({ kind }) => kind)).toEqual(["missing-export", "unresolved-replacement"]);

    const [stale] = verifyOwners(collectFacts({
      "src/area/owner.ts": "export interface Session { aliases(ids: string[]): string[]; }\nexport function resolveTarget() { return 1; }\n",
      "src/area/other.ts": "import type { Session } from './owner'; export const ok = (session: Session) => session.aliases([]);\n",
      "src/area/allowed.ts": "export const clean = 1;\n",
    }), manifest);
    expect(stale?.issues.map(({ kind }) => kind)).toEqual(["stale-allowlist"]);

    const [ambiguous] = verifyOwners(collectFacts({
      "src/area/owner.ts": "export interface Session { aliases(ids: string[]): string[]; }\nexport function resolveTarget() { return 1; }\nexport function resolveTarget() { return 2; }\n",
      "src/area/allowed.ts": "import type { Session } from './owner'; export const ok = (session: Session) => session.aliases([]);\n",
    }), manifest);
    expect(ambiguous?.status).toBe("ambiguous");
    expect(ambiguous?.issues.map(({ kind }) => kind)).toEqual(["ambiguous-export"]);

    const [unresolved] = verifyOwners({ presentFiles: ["src/area/owner.ts"] }, manifest);
    expect(unresolved?.status).toBe("unresolved");
    expect(unresolved?.issues.map(({ kind }) => kind)).toEqual(["unresolved-export"]);

    const staticAndInstance = parseOwnersManifest(JSON.stringify({
      version: 1, owners: [{ ...manifest.owners[0], replaces: ["Session.aliases"] }],
    }));
    const clashFacts = collectFacts({
      "src/area/owner.ts": "export class Session { static aliases() { return 1; } aliases() { return 2; } }\nexport function resolveTarget(x: string) { return x; }\n",
      "src/area/allowed.ts": "import { Session } from './owner'; export const ok = (s: Session) => [Session.aliases(), s.aliases()];\n",
      "src/area/bypass.ts": "import { Session } from './owner'; export const hit = (s: Session) => [Session.aliases(), s.aliases()];\n",
    });
    const [clash] = verifyOwners(clashFacts, staticAndInstance);
    expect(clash?.issues.map(({ kind }) => kind)).toEqual(["unresolved-replacement"]);
    expect(scopedBypassFindings(staticAndInstance, clashFacts, { changedFiles: ["src/area/bypass.ts"] })).toEqual([]);
  });
});

describe("syncArchLensDocument and removeOwnersSection", () => {
  it("creates, pins, refreshes, and removes only the managed owners block", () => {
    const manifest = parseOwnersManifest(baseManifestJson);
    const facts = collectFacts({
      "src/area/owner.ts": "export interface Session { aliases(ids: string[]): string[]; }\nexport function resolveTarget(id: string): string { return id; }\n",
      "src/area/allowed.ts": "import type { Session } from './owner'; export const ok = (session: Session) => session.aliases([]);\n",
      "src/area/use.ts": "import { resolveTarget } from './owner'; export const used = resolveTarget('a');\n",
    });
    const section = renderOwnersSection("src/area", verifyOwners(facts, manifest));
    expect(section).toContain("src/area/use.ts:1");
    expect(syncArchLensDocument(undefined, section, "src/area")).toBe(`# src/area\n\n${section}\n`);

    const pinned = syncArchLensDocument("# src/area\n\n## Hand-written notes\nKeep me.\n", section, "src/area");
    expect(pinned.indexOf(OWNERS_START)).toBeLessThan(pinned.indexOf("## Hand-written notes"));
    expect(pinned).toContain("Keep me.");

    const updated = syncArchLensDocument(pinned, `${OWNERS_START}\nupdated\n${OWNERS_END}`, "src/area");
    expect(updated).toContain("updated");
    expect(updated).toContain("Keep me.");
    expect(updated).not.toContain("resolveTarget");

    const removed = removeOwnersSection(pinned);
    expect(removed).toBe("# src/area\n\n## Hand-written notes\nKeep me.\n");
    expect(removed).not.toContain(OWNERS_START);

    for (const bad of [`${OWNERS_START}\nnotes\n${OWNERS_START}\ngen\n${OWNERS_END}`, `notes\n${OWNERS_END}`, `${OWNERS_END}\nnotes\n${OWNERS_START}`]) {
      expect(() => syncArchLensDocument(bad, section, "src/area")).toThrow(/Malformed owners markers/u);
      expect(() => removeOwnersSection(bad)).toThrow(/Malformed owners markers/u);
    }
  });
});

describe("scopedBypassFindings", () => {
  it("catches direct and aliased-receiver bypasses once per site while ignoring unrelated methods, comments, tests, and allowlisted files", () => {
    const manifest = parseOwnersManifest(JSON.stringify({
      version: 1,
      owners: [
        ...parseOwnersManifest(baseManifestJson).owners,
        {
          id: "resolve-origin",
          intent: "Resolve origin safely",
          scope: ["src/area/*.ts"],
          owner: { file: "src/area/owner.ts", export: "originFor" },
          replaces: ["session.aliases"],
          allowlist: [{ file: "src/area/allowed.ts", reason: "Primes raw aliases." }],
          why: "Ambiguous origins must fail closed through one resolver.",
        },
      ],
    }));
    const facts = collectFacts({
      "src/area/owner.ts": "export interface Session { aliases(ids: string[]): string[]; }\nexport function resolveTarget(id: string): string { return id; }\nexport function originFor(id: string): string { return id; }\n",
      "src/area/allowed.ts": "import type { Session } from './owner'; export const ok = (session: Session) => session.aliases([]);\n",
      "src/area/use.ts": "import { resolveTarget } from './owner'; export const used = resolveTarget('ok');\n",
      "src/area/bypass.ts": [
        "import type { Session } from './owner';",
        "// session.aliases([]) in comment",
        "const text = 'session.aliases([]) in string';",
        "const other = { aliases: (ids: string[]) => ids };",
        "export const unrelated = () => [text, other.aliases([])];",
        "export const direct = (session: Session) => session.aliases([]);",
        "export const aliased = (session: Session) => { const s = session; return s.aliases([]); };",
      ].join("\n"),
      "src/area/bypass.test.ts": "import type { Session } from './owner'; export const t = (session: Session) => session.aliases([]);\n",
      "src/other/file.ts": "import type { Session } from '../area/owner'; export const out = (session: Session) => session.aliases([]);\n",
    });
    const verifications = verifyOwners(facts, manifest);
    const findings = scopedBypassFindings(manifest, facts, {
      changedFiles: ["src/area/bypass.ts", "src/area/allowed.ts", "src/area/bypass.test.ts", "src/other/file.ts"],
      verifications,
    });
    expect(findings.map(({ ruleId, source }) => [ruleId, source.filePath, source.line])).toEqual([
      ["scoped-bypass:resolve-target+resolve-origin", "src/area/bypass.ts", 6],
      ["scoped-bypass:resolve-target+resolve-origin", "src/area/bypass.ts", 7],
    ]);
    expect(findings[0]!.how).toContain("resolveTarget()");
    expect(findings[0]!.how).toContain("originFor()");
  });
});

describe("testOnlyExportFindings", () => {
  it("flags test-only exports while keeping template-interpolated, internal, entry, and type-only exports alive", () => {
    const facts = collectFacts({
      "src/pkg/index.ts": "export function entryOnly() { return 1; }\nexport { reexported } from './mod';\n",
      "src/pkg/mod.ts": [
        "export function deadInProd() { return 1; }",
        "export function templateUsed() { return 2; }",
        "export function internalHelper() { return 3; }",
        "export const usesHelper = () => internalHelper();",
        "export function reexported() { return 4; }",
        "export function liveAtRoot() { return 5; }",
        "export type TypeOnly = string;",
      ].join("\n"),
      "main.ts": "import { liveAtRoot } from './src/pkg/mod'; export const runRoot = () => liveAtRoot();\n",
      "src/pkg/consumer.ts": "import { templateUsed } from './mod'; export const run = () => `value=${templateUsed()}`;\n",
      "src/pkg/mod.stories.tsx": "import { deadInProd, templateUsed, internalHelper, reexported, liveAtRoot } from './mod';\nexport const demo = () => [deadInProd(), templateUsed(), internalHelper(), reexported(), liveAtRoot()];\n",
    });
    const findings = testOnlyExportFindings(facts);
    expect(findings.map(({ source, what }) => [source.filePath, source.line, what])).toEqual([
      ["src/pkg/mod.ts", 1, "Export `deadInProd` has no resolved production reference in the captured tree; only tests or stories reference it (1 file(s), e.g. src/pkg/mod.stories.tsx)."],
    ]);
    expect(findings[0]!.how).toContain("external, dynamic, or uncaptured callers");
  });
});

describe("eslintOwnersConfig", () => {
  it("merges overlapping owners and states plainly that selectors are syntax-only", () => {
    const manifest = parseOwnersManifest(JSON.stringify({
      version: 1,
      owners: [
        ...parseOwnersManifest(baseManifestJson).owners,
        {
          id: "resolve-origin",
          intent: "Resolve origin",
          scope: ["src/area/*.ts"],
          owner: { file: "src/area/owner.ts", export: "originFor" },
          replaces: ["session.aliases", "legacy/helper"],
          allowlist: [{ file: "src/area/allowed.ts", reason: "Primes raw aliases." }],
          why: "Ambiguous origins must fail closed through one resolver.",
        },
      ],
    }));
    const blocks = eslintOwnersConfig(manifest);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.rules["no-restricted-syntax"]).toBeDefined();
    expect(blocks[0]!.rules["no-restricted-imports"]).toBeDefined();
    const text = emitEslintOwnersConfig(manifest);
    expect(text).toContain("aliased receivers");
    expect(text).toContain("resolveTarget / originFor");
    expect(text).toContain("legacy/helper");
  });
});
