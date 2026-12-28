import { checkBrowserLibrary } from "@/server/library-session";
import { z } from "zod";
import { endpoint, InvalidInput } from "@/server/v7-http";
import { respond, body } from "@/server/http";
import { venue, venueInput, venueList } from "@/shared";

export function GET() {
  return respond(venueList, (repo) => repo.listVenues());
}
export async function POST(request: Request) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(
    venue,
    async (repo) => repo.addVenue(await body(request, venueInput)),
    201,
  );
}

// Submit the IDs returned by the individual create/enable operations as one selection.
export async function PUT(request: Request) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return endpoint(async (repo) => {
    const { venueIds, replaceStarterVenues } = await body(
      request,
      z.strictObject({
        venueIds: z.array(z.string().min(1).max(128)).min(1).max(500),
        replaceStarterVenues: z.boolean().default(false),
      }),
    );
    const db = repo.client,
      ids = JSON.stringify([...new Set(venueIds)]);
    return db
      .transaction(() => {
        if (
          db
            .prepare(
              "SELECT count(*) FROM venues WHERE id IN (SELECT value FROM json_each(?))",
            )
            .pluck()
            .get(ids) !== new Set(venueIds).size
        )
          throw new InvalidInput("存在未保存的刊会");
        db.prepare(
          "UPDATE venues SET enabled=1 WHERE id IN (SELECT value FROM json_each(?))",
        ).run(ids);
        const disabled = replaceStarterVenues
          ? db
              .prepare(
                "UPDATE venues SET enabled=0 WHERE enabled=1 AND id IN (SELECT venue_id FROM venue_catalog_links WHERE origin='starter') AND id NOT IN (SELECT value FROM json_each(?))",
              )
              .run(ids).changes
          : 0;
        if (replaceStarterVenues)
          db.exec("UPDATE workspace_state SET discovery_mode='personal' WHERE id=1");
        return { ok: true, disabled };
      })
      .immediate();
  });
}
