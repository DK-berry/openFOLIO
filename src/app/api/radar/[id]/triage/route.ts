import { checkBrowserLibrary } from "@/server/library-session";
import { radarTarget } from "@/server/papers/radar-evidence";
import { rememberFeedback } from "@/server/ai/memory";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { identifiers, matchesWork, normalizeArxivId } from "@/shared/identifiers";
import { body, getId, InvalidInput, respond, type Context } from "@/server/http";
import { harvestAuthorsOnPaperSaved } from "@/server/social/enrich";
import { refreshScholarGraphInBackground } from "@/server/social/graph";
import { storedPaper, storedRadarItem } from "@/server/db/publication-links";
import {
  highlights,
  notes,
  paperCollectionItems,
  papers,
  radarItems,
} from "@/server/db/schema";
import { radarHooks } from "@/server/connectors/registry";
import { elsevierDoi } from "@/shared/elsevier-doi";
import { deriveOaPdfUrl, downloadAndParsePaperPdf } from "@/server/pipeline/pdf";
import {
  harvestedScholar,
  paperImportance,
  id,
  type HarvestedScholar,
  type Paper,
} from "@/shared";

const downloads = new Map<string, Promise<Paper>>();

const status = {
  save: "saved",
  save_and_queue_pdf: "saved",
  dismiss: "dismissed",
  snooze: "snoozed",
  restore: "new",
} as const;
const input = z
  .strictObject({
    action: z.enum(["save", "save_and_queue_pdf", "dismiss", "snooze", "restore"]),
    undoPaperId: id.optional(),
    importance: paperImportance.optional(),
  })
  .refine((v) => !v.undoPaperId || status[v.action] !== "saved")
  .refine((v) => v.importance === undefined || status[v.action] === "saved");
const response = z.strictObject({
  ok: z.literal(true),
  item: storedRadarItem,
  paper: storedPaper.optional(),
  undoPaperId: id.optional(),
  addedScholars: z.array(harvestedScholar).optional(),
});

export function POST(request: Request, context: Context) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(response, async (repo) => {
    const radarItemId = await getId(context);
    const { action, undoPaperId, importance } = await body(request, input);
    const triageStatus = status[action];
    const result = repo.db.transaction(
      (tx) => {
        const original = repo.getRadar(radarItemId);
        if (!original) return;
        let saved: Paper | undefined;
        let createdId: string | undefined;
        if (undoPaperId) {
          // Undo owns only a newly created, untouched library entry. Never cascade notes.
          const paper = repo.getPaper(undoPaperId);
          if (
            !paper ||
            original.triageStatus !== "saved" ||
            paper.radarItemId !== radarItemId ||
            paper.metadata.source !== "triage" ||
            paper.updatedAt !== paper.createdAt ||
            paper.readStatus !== "unread" ||
            paper.pdfStatus !== "none" ||
            tx
              .select()
              .from(paperCollectionItems)
              .where(eq(paperCollectionItems.paperId, paper.id))
              .get() ||
            tx.select().from(notes).where(eq(notes.paperId, paper.id)).get() ||
            tx.select().from(highlights).where(eq(highlights.paperId, paper.id)).get()
          )
            return;
          tx.delete(papers).where(eq(papers.id, paper.id)).run();
        }
        if (triageStatus === "saved") {
          const { key: uniqueKey, evidence } = radarTarget(tx, original);
          const {
            title,
            authors,
            abstract,
            publishedAt,
            doi,
            arxivId,
            externalUrl,
            oaPdfUrl,
            citationCount,
            venueId,
            editionId,
            aiScore,
            aiTldr,
            aiTransferNote,
            matchedDirectionIds,
          } = original;
          const now = new Date().toISOString();
          let paper = tx
            .insert(papers)
            .values({
              radarItemId,
              uniqueKey,
              title,
              authors,
              abstract,
              publishedAt,
              doi,
              arxivId,
              externalUrl,
              oaPdfUrl,
              citationCount,
              importance,
              directionIds: matchedDirectionIds,
              createdAt: now,
              updatedAt: now,
              metadata: {
                source: "triage",
                publicationEvidence: evidence,
                venueId,
                editionId,
                aiScore,
                aiTldr,
                aiTransferNote,
                matchedDirectionIds,
              },
            })
            .onConflictDoNothing({ target: papers.uniqueKey })
            .returning()
            .get();
          if (!paper) {
            paper = tx
              .select()
              .from(papers)
              .where(eq(papers.uniqueKey, uniqueKey))
              .get()!;
            // A DOI can coexist with a preprint URL. Resolve the URL only
            // for the same work and never connect conflicting preprint IDs.
            const preprints = new Set([paper, original].flatMap((record) => [
              identifiers(record).arxivId,
              normalizeArxivId(record.externalUrl),
              normalizeArxivId(record.oaPdfUrl),
            ]).filter(Boolean));
            if (preprints.size > 1)
              throw new InvalidInput("雷达与文献标识冲突，请先核对版本", undefined, 409);
            const linkedPdf = !paper.pdfPath && !deriveOaPdfUrl(paper) && matchesWork(paper, original)
              ? deriveOaPdfUrl(original) : null;
            const availablePdf = paper.oaPdfUrl ?? oaPdfUrl ?? linkedPdf;
            if (
              paper.radarItemId !== radarItemId ||
              (importance !== undefined && paper.importance !== importance) ||
              paper.oaPdfUrl !== availablePdf
            )
              paper = tx
                .update(papers)
                .set({
                  radarItemId,
                  importance,
                  oaPdfUrl: availablePdf,
                  directionIds: paper.directionIds.length
                    ? paper.directionIds
                    : matchedDirectionIds,
                })
                .where(eq(papers.id, paper.id))
                .returning()
                .get();
          } else if (action === "save") createdId = paper.id;
          saved = paper;
        }
        const item = tx
          .update(radarItems)
          .set({ triageStatus })
          .where(eq(radarItems.id, radarItemId))
          .returning()
          .get();
        rememberFeedback(
          repo,
          "triage:" + radarItemId,
          item.matchedDirectionIds,
          triageStatus === "saved"
            ? "direction"
            : triageStatus === "dismissed"
              ? "dislike"
              : null,
          "triage_feedback",
        );
        return {
          ok: true as const,
          item,
          paper: saved,
          undoPaperId: createdId,
        };
      },
      { behavior: "immediate" },
    );
    const paper = result?.paper;
    let addedScholars: HarvestedScholar[] | undefined;
    if (result?.item && triageStatus === "saved") {
      try {
        const harvest =
          radarHooks().onPaperSavedHarvestAuthors ?? harvestAuthorsOnPaperSaved;
        const harvested = await harvest(repo, result.item);
        if (harvested.addedScholars.length > 0) {
          addedScholars = harvested.addedScholars;
        }
      } catch (error) {
        console.error("Folio bookmark author harvest failed", error);
      }
    }
    if (result && (triageStatus === "saved" || undoPaperId)) {
      refreshScholarGraphInBackground(repo);
    }
    const baseResult = result && addedScholars ? { ...result, addedScholars } : result;
    if (!paper || action !== "save_and_queue_pdf" || paper.pdfStatus === "ready")
      return baseResult;

    // Commit the library entry before doing network I/O. Concurrent requests
    // share the pipeline's job and return the same final paper.
    const pending = downloads.get(paper.id);
    if (pending) return { ...baseResult!, paper: await pending };
    if (!deriveOaPdfUrl(paper) && !elsevierDoi(paper.doi)) {
      if (paper.pdfStatus === "queued") {
        const updated = repo.db
          .update(papers)
          .set({ pdfStatus: "none" })
          .where(eq(papers.id, paper.id))
          .returning()
          .get();
        return { ...baseResult!, paper: updated };
      }
      return baseResult;
    }
    if (paper.pdfStatus === "downloading") return baseResult;
    const download = downloadAndParsePaperPdf(repo, paper.id)
      .then(({ paper }) => paper)
      .catch((error) => {
        // A failed download is still a successful save, with a local upload fallback.
        const updated = repo.getPaper(paper.id);
        if (updated?.pdfStatus === "failed") return updated;
        throw error;
      })
      .finally(() => downloads.delete(paper.id));
    downloads.set(paper.id, download);
    return { ...baseResult!, paper: await download };
  });
}
