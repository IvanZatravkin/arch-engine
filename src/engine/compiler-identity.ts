import { loadTs7Libraries } from "../snapshot/ts7-libraries";

export const typescriptProviderKey = "typescript-v4";
export const typescriptFactsVersion = 8;

/** Shared by store keys and consumers that cache projections before opening the engine. */
export const compilerIdentity = (): string | undefined => {
  try {
    const { identity } = loadTs7Libraries();
    if (!identity) return undefined;
    return [
      identity,
      typescriptProviderKey,
      `facts/${typescriptFactsVersion}`,
      "workspace-resolver/3",
      "signature-printer/4",
      "review-evidence/5",
    ].join(";");
  } catch {
    // Collection can explain a missing compiler. A cache hit would mask the failure.
    return undefined;
  }
};
