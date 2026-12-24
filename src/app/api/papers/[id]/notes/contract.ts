import { z } from "zod";
import { apiError, note } from "@/shared";

export const revisionedNote = note.extend({ revision: z.int().positive() });
export const revisionedNoteEnvelope = z.strictObject({
  note: revisionedNote.nullable(),
});
export const noteConflict = revisionedNoteEnvelope.extend(apiError.shape);
