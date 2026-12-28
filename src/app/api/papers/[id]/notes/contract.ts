import { z } from "zod";
import { apiError, note } from "@/shared";

export const noteLibraryHeader = "X-Note-Library";
export const revisionedNote = note.extend({
  revision: z.int().positive(),
  evidenceStatus: z.enum(["personal", "bound", "stale", "needs_review"]).optional(),
});
export const revisionedNoteEnvelope = z.strictObject({
  note: revisionedNote.nullable(),
});
export const noteConflict = revisionedNoteEnvelope.extend(apiError.shape);
