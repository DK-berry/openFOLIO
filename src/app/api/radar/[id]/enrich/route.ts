import { checkBrowserLibrary } from "@/server/library-session";
import {contextProfile} from "@/server/ai/research-context";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getId, parse, respond, type Context } from "@/server/http";
import { enrichSingleCandidate } from "@/server/ai/scorer";
import { normalizedPaperCandidate } from "@/server/connectors/types";
import { radarItems } from "@/server/db/schema";
import { isDegenerateRadarCopy } from "@/shared/radar-copy";
import { storedRadarItem } from "@/server/db/publication-links";

const enrichResponse = z.strictObject({
  ok: z.literal(true),
  item: storedRadarItem,
  mode: z.enum(["llm", "rules"]),
});

export function POST(request: Request, context: Context) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(enrichResponse, async (repo) => {
    const radarItemId = await getId(context);
    const existing = repo.getRadar(radarItemId);
    if (!existing) return undefined;

    const venue = existing.venueId
      ? repo.getVenue(existing.venueId)
      : undefined;
    const links = storedRadarItem.parse(existing);
    const candidate = parse(normalizedPaperCandidate, {
      uniqueKey: existing.uniqueKey,
      title: existing.title,
      authors: existing.authors,
      externalUrl: links.externalUrl,
      abstract: existing.abstract ?? undefined,
      publishedAt: existing.publishedAt ?? undefined,
      doi: existing.doi ?? undefined,
      arxivId: existing.arxivId ?? undefined,
      oaPdfUrl: links.oaPdfUrl ?? undefined,
      citationCount: existing.citationCount ?? undefined,
      venueAbbr: venue?.abbr,
      venueFullName: existing.venueFullName ?? venue?.fullName ?? undefined,
      venueTier: existing.venueTier ?? venue?.rankValue ?? undefined,
      authorProfiles: existing.authorProfiles,
      rawSource: "openalex",
    });

    const enriched = await enrichSingleCandidate(
      candidate,
      repo.listDirections(),
      contextProfile(repo),
    );

    const updated = repo.db
      .update(radarItems)
      .set({
        aiTldr:
          enriched.aiTldr ||
          (isDegenerateRadarCopy(existing.aiTldr) ? "" : existing.aiTldr),
        aiTransferNote:
          enriched.aiTransferNote ||
          (isDegenerateRadarCopy(existing.aiTransferNote)
            ? ""
            : existing.aiTransferNote),
        aiScore: existing.aiScore ?? enriched.aiScore,
        matchedDirectionIds: existing.matchedDirectionIds.length
          ? existing.matchedDirectionIds
          : enriched.matchedDirectionIds,
      })
      .where(eq(radarItems.id, radarItemId))
      .returning()
      .get();

    return {
      ok: true as const,
      item: updated,
      mode: enriched.mode,
    };
  });
}
