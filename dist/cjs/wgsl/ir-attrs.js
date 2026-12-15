"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.helperEquivalenceProblem = exports.wgslIrDeclarationAttrs = void 0;
const wgslIrDeclarationAttrs = (fact) => {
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
exports.wgslIrDeclarationAttrs = wgslIrDeclarationAttrs;
const helperEquivalenceProblem = (fact, fileVersion) => {
    const reason = fact.helperEquivalenceError?.trim() || (!fact.helperEquivalenceForm?.trim() ? "no form returned"
        : !fileVersion || fact.helperEquivalenceVersion !== fileVersion ? "missing or inconsistent helper-equivalence version" : undefined);
    return reason === undefined ? undefined : `Naga helper-equivalence form is unavailable for ${fact.name}: ${reason}`;
};
exports.helperEquivalenceProblem = helperEquivalenceProblem;
