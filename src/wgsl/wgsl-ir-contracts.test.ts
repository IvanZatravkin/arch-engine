import { describe, expect, it } from "@jest/globals";

import { decodeNagaHelperEquivalence } from "./ir-contracts";

describe("Naga helper-equivalence capability decoding", () => {
  it("keeps an older bridge and a malformed optional capability unavailable", () => {
    expect(decodeNagaHelperEquivalence({ version: "30.0.2" }, [])).toBeUndefined();
    expect(decodeNagaHelperEquivalence({ helper_equivalence_version: "naga-30.0.2-v1" }, [
      { helper_equivalence_version: "naga-30.0.2-v1", helper_equivalence_form: 42 },
    ])).toBeUndefined();
    expect(decodeNagaHelperEquivalence({ helper_equivalence_version: "naga-30.0.2-v1" }, [
      { helper_equivalence_version: "naga-30.0.2-v1", helper_equivalence_form: "{}" },
      { helper_equivalence_version: "naga-30.0.2-v2", helper_equivalence_form: "{}" },
    ])).toBeUndefined();
  });

  it("accepts versioned forms, explicit per-function failures, and zero-function files", () => {
    expect(decodeNagaHelperEquivalence({ helper_equivalence_version: "naga-30.0.2-v1" }, [])).toEqual({
      version: "naga-30.0.2-v1", functions: [],
    });
    expect(decodeNagaHelperEquivalence({ helper_equivalence_version: "naga-30.0.2-v1" }, [
      { helper_equivalence_version: "naga-30.0.2-v1", helper_equivalence_form: "{}" },
      { helper_equivalence_version: "naga-30.0.2-v1", helper_equivalence_error: "output budget exceeded" },
    ])).toEqual({ version: "naga-30.0.2-v1", functions: [{ form: "{}" }, { error: "output budget exceeded" }] });
  });
});
