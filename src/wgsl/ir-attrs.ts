/** Purpose: Build the shared declaration attributes for paired and Naga-only WGSL IR facts. */
import type { Attrs } from "../engine/schema";

interface IrDeclarationAttributes {
  readonly canonicalCertainty?: string;
  readonly canonicalForm?: string;
  readonly canonicalKind?: string;
  readonly canonicalVersion?: string;
  readonly helperEquivalenceVersion?: "naga-30.0.2-v1";
  readonly helperEquivalenceForm?: string;
  readonly helperEquivalenceError?: string;
  readonly isTrivial?: boolean;
  readonly stage?: string | null;
}

export const wgslIrDeclarationAttrs = (fact: IrDeclarationAttributes): Attrs | undefined => {
  const attrs = {
    ...(fact.stage == null ? {} : { stage: fact.stage }),
    ...(fact.canonicalForm === undefined ? {} : {
      canonicalCertainty: fact.canonicalCertainty ?? "structural (IR)",
      canonicalForm: fact.canonicalForm,
      canonicalKind: fact.canonicalKind ?? "naga-ir",
      canonicalVersion: fact.canonicalVersion ?? "30.0.2",
      isTrivial: fact.isTrivial ?? false,
    }),
    ...(fact.stage != null || fact.helperEquivalenceVersion === undefined || fact.helperEquivalenceError !== undefined || !fact.helperEquivalenceForm?.trim() ? {} : {
      helperEquivalenceForm: fact.helperEquivalenceForm,
      helperEquivalenceVersion: fact.helperEquivalenceVersion,
    }),
  };
  return Object.keys(attrs).length === 0 ? undefined : attrs;
};

export const helperEquivalenceProblem = (fact: {
  readonly name: string;
  readonly helperEquivalenceVersion?: string;
  readonly helperEquivalenceError?: string;
  readonly helperEquivalenceForm?: string;
}, fileVersion?: string): string | undefined => {
  const reason = fact.helperEquivalenceError?.trim() || (!fact.helperEquivalenceForm?.trim() ? "no form returned"
    : !fileVersion || fact.helperEquivalenceVersion !== fileVersion ? "missing or inconsistent helper-equivalence version" : undefined);
  return reason === undefined ? undefined : `Naga helper-equivalence form is unavailable for ${fact.name}: ${reason}`;
};
