import { eq, or } from "drizzle-orm";
import {
  combineEvidence,
  evidenceList,
  subjectOf,
  type Evidence,
} from "@/shared/publication-status";
import { incompatible, matchesWork } from "@/shared/identifiers";
import type { Repository } from "../db";
import { papers, radarItems, v3Cache } from "../db/schema";
import { offerChanges } from "./review";
import { exactTitle, resolvePaper, strong } from "./identity";
import { InvalidInput } from "../http";

type Tx = Pick<Repository["db"], "select" | "insert" | "update">;
const cacheKey = (id: string) => "publication:evidence:" + id;

export function radarEvidence(tx: Pick<Tx, "select">, id: string) {
  const cached = tx
    .select()
    .from(v3Cache)
    .where(eq(v3Cache.key, cacheKey(id)))
    .get();
  return evidenceList.safeParse(cached?.value).data ?? [];
}

type Item = typeof radarItems.$inferSelect;

export function radarTarget(tx: Tx, item: Item, saving = true) {
  const linked = tx
    .select()
    .from(papers)
    .where(eq(papers.radarItemId, item.id))
    .get();
  if (linked && incompatible(linked, item))
    throw new InvalidInput("雷达与文献标识冲突，请先核对版本", undefined, 409);
  const byKey = tx
    .select()
    .from(papers)
    .where(eq(papers.uniqueKey, item.uniqueKey))
    .get();
  // Explicit legacy radar keys can name separately curated entries. Never
  // transfer a paper away from another radar record merely on a DOI match.
  const local =
    linked ??
    (byKey &&
    !byKey.radarItemId &&
    !incompatible(byKey, item) &&
    (matchesWork(byKey, item) ||
      (!strong(byKey) &&
        byKey.externalUrl === item.externalUrl &&
        exactTitle(byKey.title) === exactTitle(item.title)))
      ? byKey
      : undefined);
  const target = local
    ? { paper: local, key: local.uniqueKey }
    : resolvePaper(tx, item, true);
  const evidence = radarEvidence(tx, item.id).filter(
    (e) => e.subject === subjectOf(item),
  );
  if (saving && !linked && target.paper && matchesWork(target.paper, item)) {
    const paper = offerChanges(tx, target.paper, item, "巡检", evidence);
    return { ...target, paper, evidence };
  }
  return { ...target, evidence };
}

// Unfiled radar hits have no paper metadata yet. Cache only compact assertions,
// scoped to this database and radar ID. Saved papers own their durable copy.
export function recordRadarEvidence(
  tx: Tx,
  id: string,
  row: {
    title: string;
    authors: string[];
    publishedAt?: string;
    abstract?: string;
    doi?: string;
    arxivId?: string;
    uniqueKey: string;
    evidence?: Evidence[];
  },
) {
  const updates = row.evidence?.filter(
    (e) =>
      e.subject ===
      subjectOf({
        ...row,
        doi: row.doi ?? null,
        arxivId: row.arxivId ?? null,
      }),
  );
  if (updates?.length) {
    const value = combineEvidence(radarEvidence(tx, id), updates);
    const key = cacheKey(id);
    const expiresAt = new Date(Date.now() + 365 * 86400000).toISOString();
    tx.insert(v3Cache)
      .values({ key, value, expiresAt })
      .onConflictDoUpdate({ target: v3Cache.key, set: { value, expiresAt } })
      .run();
  }
  const saved = tx
    .select()
    .from(papers)
    .where(or(eq(papers.radarItemId, id), eq(papers.uniqueKey, row.uniqueKey)))
    .all();
  for (const paper of saved) {
    if (matchesWork(row, paper)) offerChanges(tx, paper, row, "巡检", updates);
  }
}
