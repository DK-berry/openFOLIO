import { z } from "zod";
import { id, radarItem, radarStream, searchQuery } from "@/shared";

const yearNumber = z.coerce.number().int().min(1000).max(9998).optional();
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
