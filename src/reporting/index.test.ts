import { describe, expect, it } from "@jest/globals";

import { finding } from "../core";

import { formatFindings } from "./index";

describe("architecture finding reporting", () => {
  it("groups only exact guidance tuples while preserving first-seen occurrence details", () => {
    const findings = [
      finding("shared-rule", "src/first.ts", "First relationship.", "Shared why.", "Shared how.", 10, 1),
      finding("single-rule", "src/single.ts", "Singleton relationship.", "Single why.", "Single how."),
      finding("shared-rule", "src/second.ts", "Second relationship.", "Shared why.", "Shared how.", 7, 3),
      finding("shared-rule", "src/different-why.ts", "Different why relationship.", "Other why.", "Shared how.", 4),
      finding("shared-rule", "src/different-how.ts", "Different how relationship.", "Shared why.", "Other how.", 5, 6),
    ];

    expect(formatFindings(findings)).toBe([
      "FINDING shared-rule (2 occurrences)",
      "WHAT:",
      "- src/first.ts:10:1 — First relationship.",
      "- src/second.ts:7:3 — Second relationship.",
      "WHY: Shared why.",
      "HOW: Shared how.",
      "",
      "FINDING single-rule (1 occurrence)",
      "WHAT:",
      "- src/single.ts — Singleton relationship.",
      "WHY: Single why.",
      "HOW: Single how.",
      "",
      "FINDING shared-rule (1 occurrence)",
      "WHAT:",
      "- src/different-why.ts:4 — Different why relationship.",
      "WHY: Other why.",
      "HOW: Shared how.",
      "",
      "FINDING shared-rule (1 occurrence)",
      "WHAT:",
      "- src/different-how.ts:5:6 — Different how relationship.",
      "WHY: Shared why.",
      "HOW: Other how.",
    ].join("\n"));
  });
});
