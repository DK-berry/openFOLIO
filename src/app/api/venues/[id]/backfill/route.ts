import { z } from "zod";
import { body, getId, respond, type Context } from "@/server/http";
import { enqueueBackfill } from "@/server/pipeline/ports";
import { id, jobTicket, year } from "@/shared";

const venueBackfillInput = z.strictObject({
  yearFrom: year.optional(),
  yearTo: year.optional(),
  directionIds: z.array(id).optional(),
  maxPerSlice: z.int().positive().max(1000).optional(),
  limitPerSlice: z.int().positive().max(1000).optional(),
  useLlm: z.boolean().optional(),
});

async function parseOptionalBody(request: Request) {
  const contentLength = request.headers.get("content-length");
  const contentType = request.headers.get("content-type");
  if (contentLength === "0" || !contentType) {
    return venueBackfillInput.parse({});
  }
  return body(request, venueBackfillInput, 64 * 1024);
}

export function POST(request: Request, context: Context) {
  return respond(
    jobTicket,
    async (repo) => {
      const venue = repo.getVenue(await getId(context));
      if (!venue) return undefined;
      const parsed = await parseOptionalBody(request);
      return enqueueBackfill(repo, {
        mode: "single_venue",
        venueIds: [venue.id],
        yearFrom: parsed.yearFrom ?? 2015,
        yearTo: parsed.yearTo ?? 2026,
        directionIds: parsed.directionIds,
        maxPerSlice: parsed.maxPerSlice ?? parsed.limitPerSlice ?? 50,
        includeClassics: false,
        useLlm: parsed.useLlm ?? false,
      });
    },
    202,
  );
}
