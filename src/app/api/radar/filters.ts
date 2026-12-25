import { z } from "zod";
import { id, radarItem, radarStream, searchQuery } from "@/shared";

import { archiveYear, archiveYearsQuery } from "@/shared/backfill-range";
const yearNumber = z.coerce.number().pipe(archiveYear).optional();
const enabled = z
  .literal("1")
  .transform(() => true)
  .optional();

export const feedFilters = searchQuery.extend({
  stream: radarStream.default("latest"),
  year: z
    .string()
    .regex(/^(?:classic|\d{4})$/)
    .optional(),
  years: archiveYearsQuery.optional(),
  yearFrom: yearNumber,
  yearTo: yearNumber,
  directionId: id.optional(),
  venueId: id.optional(),
  status: radarItem.shape.triageStatus.optional(),
  minScore: z.coerce.number().min(0).max(100).optional(),
  fields: enabled,
  curated: enabled,
  relevance: z.literal("low").optional(),
  includeUnscored: enabled,
  itemScore: enabled,
});
