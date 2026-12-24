import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { shanghaiDay, type Repository } from "../db";
import { scholars, directions } from "../db/schema";
import { registerRadarHooks, type ScholarWork } from "../pipeline/ports";
import { reconcilePresetScholars } from "./presets";
import { seedScholars } from "../seed/presets";
import { recordObservation, type Transaction } from "../pulse/evidence";
import { authorWorks } from "./openalex-authors";
import { offsetDay } from "../pipeline/radar-sync";
import { harvestAuthorsOnPaperSaved } from "./enrich";

type Window = { since: string; until: string };
async function collect(repo: Repository, window: Window, signal: AbortSignal) {
  const followed = repo.db
    .select({ id: scholars.openAlexId })
    .from(scholars)
    .where(isNotNull(scholars.followedAt))
    .orderBy(scholars.openAlexId)
    .all()
    .map((s) => s.id)
    .filter((id) => /^A\d+$/.test(id));
  const byKey = new Map<string, ScholarWork>();
  const synced: string[] = [];
  let failedBatches = 0;
  for (let i = 0; i < followed.length; i += 20) {
    const ids = followed.slice(i, i + 20);
    try {
      const rows = await authorWorks(ids, window.since, signal);
      for (const { candidate, authorIds } of rows) {
        const published = candidate.publishedAt?.slice(0, 10);
        if (!published || published < window.since || published > window.until)
          continue;
        const verified = ids.filter((id) => authorIds.includes(id));
        if (!verified.length) continue;
        const prior = byKey.get(candidate.uniqueKey);
        byKey.set(candidate.uniqueKey, {
          ...candidate,
          scholarIds: [...new Set([...(prior?.scholarIds ?? []), ...verified])],
        });
      }
      synced.push(...ids);
    } catch {
      signal.throwIfAborted();
      failedBatches++;
    }
  }
  return { synced, failedBatches, works: [...byKey.values()] };
}

export async function fetchFollowedScholarWorks(
  repo: Repository,
  window: Window,
  signal: AbortSignal,
) {
  const result = await collect(repo, window, signal);
  if (result.failedBatches) throw new Error("部分关注学者的新作暂时无法获取");
  return result.works;
}

export function upsertScholarEvidence(
  tx: Transaction,
  works: ScholarWork[],
  day = shanghaiDay(),
) {
  const following = tx
    .select()
    .from(scholars)
    .where(isNotNull(scholars.followedAt))
    .all();
  const enabled = tx
    .select()
    .from(directions)
    .where(eq(directions.enabled, true))
    .all();
  let added = 0;
  for (const work of works) {
    const authors = following.filter(
      (s) =>
        work.scholarIds.includes(s.openAlexId) ||
        work.scholarIds.includes(s.id),
    );
    const first = authors[0];
    if (!first) continue;
    added += recordObservation(
      tx,
      day,
      {
        source: "scholar",
        externalId: work.uniqueKey,
        canonicalKey: work.uniqueKey,
        title: work.title,
        url: work.externalUrl,
        publishedAt: work.publishedAt ?? null,
        evidence: {
          sourceLabel: "关注学者新作",
          metricLabel:
            work.citationCount == null
              ? "关注学者"
              : "引用 " + work.citationCount,
          metricValue: work.citationCount ?? null,
          authors: work.authors,
          venue: work.venueAbbr ?? null,
          scholarId: first.openAlexId,
          scholarIds: authors.map((s) => s.openAlexId),
          scholarName: first.displayName,
          scholarAffiliation: first.affiliation,
          doi: work.doi ?? null,
          arxivId: work.arxivId ?? null,
          pdfUrl: work.oaPdfUrl ?? null,
          abstract: work.abstract ?? null,
        },
      },
      enabled,
    );
  }
  return added;
}

export async function syncScholars(
  repo: Repository,
  day = shanghaiDay(),
  signal = AbortSignal.timeout(12000),
) {
  const since = offsetDay(day, -45);
  const { synced, works, failedBatches } = await collect(
    repo,
    { since, until: day },
    signal,
  );
  signal.throwIfAborted();
  return repo.db.transaction((tx) => {
    const newWorks = upsertScholarEvidence(tx, works, day);
    const syncedScholars = tx
      .update(scholars)
      .set({ lastSyncedAt: new Date().toISOString() })
      .where(
        and(
          inArray(scholars.openAlexId, synced),
          isNotNull(scholars.followedAt),
        ),
      )
      .run().changes;
    return { syncedScholars, newWorks, failedBatches };
  });
}

const initialized = new WeakSet<Repository>();
export function registerV3SocialAndPulseHooks(repo?: Repository) {
  registerRadarHooks({
    fetchFollowedScholarWorks,
    upsertScholarEvidence,
    onPaperSavedHarvestAuthors: harvestAuthorsOnPaperSaved,
  });
  if (repo && !initialized.has(repo)) {
    seedScholars(repo);
    reconcilePresetScholars(repo.db);
    initialized.add(repo);
  }
}

export const registerV4SocialHooks = registerV3SocialAndPulseHooks;
