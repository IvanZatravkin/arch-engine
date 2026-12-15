import { persistDraft } from "@core/index";

export function autosave(): number {
  // Comment mentioning saveDraft("ignored") is skipped.
  const label = "saveDraft('ignored')";
  return persistDraft(label);
}
