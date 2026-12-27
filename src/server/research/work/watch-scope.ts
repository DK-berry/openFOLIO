import { createHash } from "node:crypto";
import { and, count, eq, gt, inArray, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { readView, where } from "@/app/api/library-views/store";
import type { Repository } from "@/server/db";
import { directions, papers, radarItems } from "@/server/db/schema";
import { id } from "@/shared/domain";
import { defaultCriteria } from "@/shared/library-views";
import { getReview, reviewFields } from "@/shared/paper-review";
import type { WatchBindingViewV1 } from "@/shared/work-items-v1";

type SourceType = WatchBindingViewV1["sourceType"];
type Scope = { digest: string; paper?: SQL; radar?: SQL; directionId?: string };
type Snapshot = { subject: string; digest: string; pdf: string | null; review: string | null };
const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("base64url");

export function resolveScope(repo: Repository, type: SourceType, key: string): Scope | undefined {
  if (type === "library_view") {
    const view = readView(repo, key);
    if (!view) return;
    const c = view.criteria;
    if (c.collectionFilter && !repo.client.prepare(
      "SELECT 1 FROM paper_collections WHERE id=?",
    ).get(c.collectionFilter)) return;
    if (c.directionFilter && !repo.client.prepare(
      "SELECT 1 FROM directions WHERE id=?",
    ).get(c.directionFilter)) return;
    return {
      digest: digest({ ...c, sortField: undefined, sortDir: undefined }),
      paper: where(c),
    };
  }
  if (type === "direction") {
    const row = repo.db.select().from(directions).where(eq(directions.id, key)).get();
    if (!row?.enabled) return;
    return {
      digest: digest([key, row.keywords, row.exclude, row.rubricPrompt]),
      directionId: key,
      paper: where({ ...defaultCriteria, directionFilter: key }),
      radar: sql`triage_status='new' AND (
        EXISTS (SELECT 1 FROM json_each(radar_items.matched_direction_ids_json) WHERE value=${key})
        OR EXISTS (SELECT 1 FROM radar_entries e, json_each(e.direction_ids_json)
          WHERE e.radar_item_id=radar_items.id AND value=${key})
      ) AND NOT EXISTS (SELECT 1 FROM papers p WHERE p.radar_item_id=radar_items.id)`,
    };
  }
  const raw = repo.client.prepare(
    "SELECT paper_ids_json FROM research_artifacts WHERE id=?",
  ).pluck().get(key);
  if (typeof raw !== "string") return;
  try {
    const ids = z.array(id).min(1).max(4096).parse(JSON.parse(raw));
    return { digest: digest([...new Set(ids)].sort()), paper: inArray(papers.id, ids) };
  } catch {
    return;
  }
}

export function countScope(repo: Repository, scope: Scope) {
  const total = repo.db.select({ n: count() }).from(papers).where(scope.paper).get()!.n;
  return total + (scope.radar
    ? repo.db.select({ n: count() }).from(radarItems).where(scope.radar).get()!.n
    : 0);
}

// Finish each SELECT before visiting rows. A live SQLite iterator would
// otherwise prevent writes to watch_members on the same connection.
function* pages<T extends { id: string }>(read: (after?: string) => T[]) {
  let after: string | undefined;
  for (;;) {
    const rows = read(after);
    yield* rows;
    if (rows.length < 256) break;
    after = rows.at(-1)!.id;
  }
}

// Use the same query plan for establishing a baseline and for inspecting
// just the event subjects. Hash values only, never review timestamps, job IDs,
// local attachment paths, reader progress or ephemeral ranking scores.
export function visitScope(
  repo: Repository,
  scope: Scope,
  subjects: { papers: string[]; radar: string[] } | undefined,
  visit: (member: Snapshot) => void,
) {
  if (!subjects || subjects.papers.length) {
    const rows = pages(after => repo.db.select({
      id: papers.id, title: papers.title, authors: papers.authors, abstract: papers.abstract,
      publishedAt: papers.publishedAt, doi: papers.doi, arxivId: papers.arxivId,
      metadata: papers.metadata, pdfStatus: papers.pdfStatus,
    }).from(papers).where(and(scope.paper, subjects && inArray(papers.id, subjects.papers),
      after ? gt(papers.id, after) : undefined)).orderBy(papers.id).limit(256).all());
    for (const { id, metadata, pdfStatus, ...fields } of rows) {
      const review = getReview({ metadata });
      const pending = reviewFields.flatMap(key => {
        const offer = review.fields[key]?.offer;
        return offer && !offer.kept ? [[key, offer.value]] : [];
      });
      visit({
        subject: "p:" + id,
        digest: digest(fields),
        pdf: pdfStatus === "ready"
          ? digest([metadata.pdfSha256 ?? metadata.pdfVersion, metadata.pdfTextStatus])
          : null,
        review: pending.length ? digest(pending) : null,
      });
    }
  }
  if (scope.radar && (!subjects || subjects.radar.length)) {
    const rows = pages(after => repo.db.select({ id: radarItems.id, title: radarItems.title })
      .from(radarItems).where(and(scope.radar, subjects && inArray(radarItems.id, subjects.radar),
        after ? gt(radarItems.id, after) : undefined)).orderBy(radarItems.id).limit(256).all());
    for (const row of rows) {
      visit({ subject: "r:" + row.id, digest: digest(row.title), pdf: null, review: null });
    }
  }
}
