import { saveDraft as writeDraft } from "@core/legacy-store";

export function submitForm(): number {
  return writeDraft("form");
}
