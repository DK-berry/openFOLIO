import { researchContext } from "../ai/research-context";
import { randomUUID } from "node:crypto";
import { distinctNewsEvents, sameNewsEvent } from "./events";
import { eq, desc, sql, inArray } from "drizzle-orm";
import { z } from "zod";
import { newsItem, newsResponse, patrolTime } from "@/shared/v4";
import { newsKindSchema } from "@/shared/v6";
import { shanghaiDay, type Repository } from "../db";
import { newsItemsV6, newsInteractions } from "../db/schema";
import { readCache, writeCache } from "../social/cache";
import { distillNews } from "./distill";
import {
  cleanNewsCommentary,
  hasBriefingQuality,
  shortenNewsText,
  isFreshNews,
  stripNewsSource,
} from "./quality";
import { getNewsPreferences, newsAffinity } from "./personalization";
import {
  diversePicks,
  extractResearchTopicTerms,
  fetchNewsCandidates,
} from "./sources";

export const newsItemV6 = newsItem.extend({
  commentaryZh: z.string().default(""),
  newsKind: newsKindSchema.default("industry"),
  conferenceTag: z.string().nullable().default(null),
});
export const newsResponseV6 = newsResponse.extend({
  items: z.array(newsItemV6),
  lastCheckedAt: z.iso.datetime().nullable().optional(),
  contentUpdatedAt: z.iso.datetime().nullable().optional(),
  staleReason: z.string().nullable().optional(),
});
export type NewsResponseV6 = z.infer<typeof newsResponseV6>;

export type NewsCacheMeta = {
  sourcesChecked: string[];
  failedSources: string[];
  generatedAt?: string;
  successful?: boolean;
  lastCheckedAt?: string;
  lastSuccessAt?: string | null;
  contentUpdatedAt?: string | null;
  staleReason?: string | null;
  lastTrigger?: "auto" | "manual";
  sourceStats?: import("./sources").NewsFetchResult["sourceStats"];
};

// Explicit projection keeps V4 and V6 table definitions interop-safe.
const newsColumnsV6 = {
  id: newsItemsV6.id,
  day: newsItemsV6.day,
  category: newsItemsV6.category,
  firstSeenAt: newsItemsV6.firstSeenAt,
  batchSlot: newsItemsV6.batchSlot,
  headlineZh: newsItemsV6.headlineZh,
  summaryZh: newsItemsV6.summaryZh,
  sourceName: newsItemsV6.sourceName,
  sourceUrl: newsItemsV6.sourceUrl,
  publishedAt: newsItemsV6.publishedAt,
  rank: newsItemsV6.rank,
  createdAt: newsItemsV6.createdAt,
  commentaryZh: newsItemsV6.commentaryZh,
  newsKind: newsItemsV6.newsKind,
  conferenceTag: newsItemsV6.conferenceTag,
};

// `newsItems` (V4) and `newsItemsV6` share one physical table name. Drizzle's
// casing cache keys by table name, so cache the full V6 column map before reads
// or writes to prevent V6-only columns from resolving to undefined.
function ensureV6NewsCasing(repo: Repository) {
  const dialect = (
    repo.db as unknown as {
      dialect?: {
        casing?: {
          clearCache?: () => void;
          cacheTable?: (table: unknown) => void;
        };
      };
    }
  ).dialect;
  const casing = dialect?.casing;
  if (!casing?.clearCache || !casing.cacheTable) return;
  casing.clearCache();
  casing.cacheTable(newsItemsV6);
}

export const newsQuery = z.object({
  day: z.iso.date().optional(),
  cachedOnly: z.enum(["0", "1"]).optional(),
});

export const newsRefreshInput = z.strictObject({
  day: z.iso.date().optional(),
  useLlm: z.boolean().optional(),
  batchSlot: patrolTime.optional(),
});

const DAILY_LIMIT = 10;
const META_TTL = 3650 * 86400_000;
const previousDay = (day: string) =>
  new Date(Date.parse(day) - 86400_000).toISOString().slice(0, 10);

function newsRows(repo: Repository, day: string) {
  ensureV6NewsCasing(repo);
  return repo.db
    .select(newsColumnsV6)
    .from(newsItemsV6)
    .where(eq(newsItemsV6.day, day))
    .orderBy(newsItemsV6.rank, newsItemsV6.id)
    .all();
}

type NewsRow = ReturnType<typeof newsRows>[number];

function cleanRows(rows: NewsRow[], topicTerms?: readonly string[]) {
  return rows.flatMap((row) => {
    if (!isFreshNews(row.publishedAt, row.day)) return [];
    const title = stripNewsSource(row.headlineZh, row.sourceName);
    const qualityOpts = { topicTerms, category: row.category };
    if (!hasBriefingQuality(title, row.summaryZh, qualityOpts)) return [];
    const headlineZh = shortenNewsText(title, 48);
    const summaryZh = shortenNewsText(row.summaryZh ?? "", 60, true);
    if (!hasBriefingQuality(headlineZh, summaryZh, qualityOpts)) return [];
    return [
      {
        ...row,
        headlineZh,
        summaryZh,
        commentaryZh: cleanNewsCommentary(row.commentaryZh),
      },
    ];
  });
}

function curatedNews(repo: Repository, rows: NewsRow[], previous: NewsRow[]) {
  const distinct = distinctNewsEvents(rows, previous);
  const actions = new Map<
    string,
    typeof newsInteractions.$inferSelect.action
  >();
  if (distinct.length) {
    for (const row of repo.db
      .select({
        newsItemId: newsInteractions.newsItemId,
        action: newsInteractions.action,
      })
      .from(newsInteractions)
      .where(
        inArray(
          newsInteractions.newsItemId,
          distinct.map((item) => item.id),
        ),
      )
      .orderBy(newsInteractions.createdAt, sql`rowid`)
      .all()) {
      actions.set(row.newsItemId, row.action);
    }
  }
  const enriched = distinct.map((row) => ({
    ...row,
    newsKind: newsKindSchema.safeParse(row.newsKind).data ?? "industry",
    userAction: actions.get(row.id) ?? null,
  }));
  const pinned = enriched.filter(
    (item) => item.userAction === "like" || item.userAction === "click",
  );
  return diversePicks(enriched, DAILY_LIMIT, pinned);
}

export function readNewsDates(repo: Repository) {
  ensureV6NewsCasing(repo);
  const topicTerms = extractResearchTopicTerms(researchContext(repo));
  const rows = repo.db
    .select(newsColumnsV6)
    .from(newsItemsV6)
    .orderBy(desc(newsItemsV6.day), newsItemsV6.rank, newsItemsV6.id)
    .all();
  const days = Map.groupBy(cleanRows(rows, topicTerms), (row) => row.day);
  return Array.from(days, ([day, items]) => ({
    day,
    count: curatedNews(repo, items, days.get(previousDay(day)) ?? []).length,
  })).filter((date) => date.count > 0);
}

export function readNews(
  repo: Repository,
  day = shanghaiDay(),
): NewsResponseV6 {
  const topicTerms = extractResearchTopicTerms(researchContext(repo));
  const rows = curatedNews(
    repo,
    cleanRows(newsRows(repo, day), topicTerms),
    cleanRows(newsRows(repo, previousDay(day)), topicTerms),
  );
  const profile = rows.length ? getNewsPreferences(repo) : null;
  const items = rows.map((row, index) => {
    const firstSeenAt = row.firstSeenAt ?? row.createdAt;
    const age = Date.now() - Date.parse(firstSeenAt);
    return {
      ...row,
      firstSeenAt,
      isNew: age >= 0 && age < 3 * 3600000,
      personalizedReason: profile
        ? newsAffinity(
            profile,
            row.category,
            row.headlineZh + " " + row.summaryZh,
          ).personalizedReason
        : null,
      rank: index + 1,
    };
  });
  const meta = readCache<NewsCacheMeta>(repo, "news:" + day);
  return {
    day,
    items,
    sourcesChecked: meta?.sourcesChecked ?? [],
    failedSources: meta?.failedSources ?? [],
    lastCheckedAt: meta?.lastCheckedAt ?? meta?.generatedAt ?? null,
    contentUpdatedAt: meta?.contentUpdatedAt ?? items[0]?.createdAt ?? null,
    staleReason: meta?.staleReason ?? null,
    generatedAt:
      meta?.generatedAt ?? items[0]?.createdAt ?? new Date().toISOString(),
  };
}

type RefreshInput = z.infer<typeof newsRefreshInput> & { automatic?: boolean };
type BatchResult = { response: NewsResponseV6; published: boolean };
const flights = new WeakMap<Repository, Map<string, Promise<BatchResult>>>();

export class NewsSourcesUnavailable extends Error {
  constructor(sources: string[]) {
    super("本次未取得可发布的快报，未响应来源：" + sources.join("、"));
  }
}

export function refreshNewsBatch(
  repo: Repository,
  input: RefreshInput = {},
): Promise<BatchResult> {
  const day = input.day ?? shanghaiDay();
  if (day !== shanghaiDay())
    return Promise.resolve({ response: readNews(repo, day), published: false });
  const pending = flights.get(repo) ?? new Map<string, Promise<BatchResult>>();
  flights.set(repo, pending);
  const active = pending.get(day);
  if (active) return active;
  const refresh = fetchAndPublish(repo, day, input).finally(() =>
    pending.delete(day),
  );
  pending.set(day, refresh);
  return refresh;
}

async function fetchAndPublish(
  repo: Repository,
  day: string,
  input: RefreshInput,
): Promise<BatchResult> {
  const generation = randomUUID();
  const generationKey = "news:generation:" + day;
  writeCache(repo, generationKey, generation, 86400_000);
  const research = researchContext(repo);
  const topicTerms = extractResearchTopicTerms(research);
  const fetched = await fetchNewsCandidates(Date.now(), { research });
  if (fetched.failedSources.length) {
    const problems = fetched.sourceIssues.map(
      (issue) =>
        `${issue.sourceKey}/${issue.attempt}: ${issue.reason === "http" ? issue.status : issue.reason}`,
    );
    console.warn("Pulse feed requests failed", problems.join(", "));
  }
  const allFailed =
    fetched.failedSources.length === fetched.sourcesChecked.length;
  const previous = cleanRows(newsRows(repo, previousDay(day)), topicTerms);
  const distilled = allFailed
    ? { items: [] }
    : await distillNews(distinctNewsEvents(fetched.candidates, previous), {
        day,
        useLlm: input.useLlm,
        profile: getNewsPreferences(repo),
        research,
      });
  const previousUrls = new Set(previous.map((row) => row.sourceUrl));
  const seenUrls = new Set<string>();
  const items = distilled.items
    .filter((item) => {
      if (
        !isFreshNews(item.publishedAt, day) ||
        !hasBriefingQuality(item.headlineZh, item.summaryZh, {
          topicTerms,
          category: item.category,
        }) ||
        previousUrls.has(item.sourceUrl) ||
        seenUrls.has(item.sourceUrl)
      ) {
        return false;
      }
      if (previous.some((prev) => sameNewsEvent(prev, item))) return false;
      seenUrls.add(item.sourceUrl);
      return true;
    })
    .slice(0, DAILY_LIMIT);
  const unavailable =
    allFailed || (!items.length && fetched.failedSources.length > 0);
  const now = new Date().toISOString();
  const published = repo.db.transaction(
    (tx) => {
      // Other connections can fetch concurrently. Only the newest started batch
      // may update rows or source status, and only while its day is still today.
      if (
        day !== shanghaiDay() ||
        readCache(repo, generationKey) !== generation
      )
        return false;
      const metaKey = "news:" + day;
      const priorMeta = readCache<NewsCacheMeta>(repo, metaKey);
      const existing = newsRows(repo, day);
      const fresh = items.some(
        (item) =>
          !existing.some(
            (row) =>
              row.sourceUrl === item.sourceUrl || sameNewsEvent(row, item),
          ),
      );
      const history = readCache<NewsCacheMeta>(repo, "news:lastCheck");
      const sourceStats = fetched.sourceStats.map((stat) => ({
        ...stat,
        lastNonEmptyAt:
          stat.lastNonEmptyAt ??
          history?.sourceStats?.find((s) => s.sourceKey === stat.sourceKey)
            ?.lastNonEmptyAt ??
          null,
      }));
      const meta: NewsCacheMeta = {
        sourcesChecked: fetched.sourcesChecked,
        failedSources: fetched.failedSources,
        successful: !unavailable,
        lastSuccessAt: unavailable ? (history?.lastSuccessAt ?? null) : now,
        lastCheckedAt: now,
        sourceStats,
        lastTrigger: input.automatic ? "auto" : "manual",
        contentUpdatedAt: fresh
          ? now
          : (priorMeta?.contentUpdatedAt ?? existing[0]?.createdAt ?? null),
        staleReason: unavailable
          ? "来源暂不可用"
          : fresh
            ? null
            : "暂无新入选文章",
        generatedAt: unavailable ? priorMeta?.generatedAt : now,
      };
      writeCache(repo, metaKey, meta, META_TTL);
      writeCache(repo, "news:lastCheck", meta, META_TTL);
      if (unavailable) return false;
      if (!fresh) return true;
      const selectedIds = new Set<string>();
      items.forEach((item, index) => {
        const {
          category,
          headlineZh,
          summaryZh,
          commentaryZh,
          newsKind,
          conferenceTag,
          sourceName,
          sourceUrl,
          publishedAt,
        } = item;
        const rank = index + 1;
        const v6Fields = {
          category,
          headlineZh,
          summaryZh,
          commentaryZh,
          newsKind,
          conferenceTag,
          sourceName,
          sourceUrl,
          publishedAt,
        };
        const prior =
          existing.find((row) => row.sourceUrl === sourceUrl) ??
          existing.find(
            (row) => !selectedIds.has(row.id) && sameNewsEvent(row, item),
          );
        if (prior) {
          const best = distinctNewsEvents([prior, item])[0]!;
          const cleanPrior = cleanRows([prior], topicTerms)[0];
          const needsRepair =
            !cleanPrior ||
            cleanPrior.headlineZh !== prior.headlineZh ||
            cleanPrior.summaryZh !== prior.summaryZh ||
            cleanPrior.commentaryZh !== prior.commentaryZh ||
            (!prior.commentaryZh && Boolean(commentaryZh)) ||
            !newsKindSchema.safeParse(prior.newsKind).success;
          const changes = best === item || needsRepair ? v6Fields : {};
          tx.update(newsItemsV6)
            .set({ rank, ...changes })
            .where(eq(newsItemsV6.id, prior.id))
            .run();
          selectedIds.add(prior.id);
          return;
        }
        const inserted = tx
          .insert(newsItemsV6)
          .values({
            day,
            ...v6Fields,
            rank,
            firstSeenAt: now,
            batchSlot: input.batchSlot ?? null,
            createdAt: now,
          })
          .onConflictDoUpdate({
            target: [newsItemsV6.day, newsItemsV6.sourceUrl],
            set: { rank, ...v6Fields },
          })
          .returning({ id: newsItemsV6.id })
          .get();
        selectedIds.add(inserted.id);
      });
      // Retain rows that carry user interactions. Scope the lookup to the
      // unused IDs for this day so growing archives do not slow down a refresh.
      const stale = existing.filter((row) => !selectedIds.has(row.id));
      if (stale.length) {
        const interacted = new Set(
          tx
            .select({ id: newsInteractions.newsItemId })
            .from(newsInteractions)
            .where(
              inArray(
                newsInteractions.newsItemId,
                stale.map((row) => row.id),
              ),
            )
            .all()
            .map((row) => row.id),
        );
        const unused = stale.filter((row) => !interacted.has(row.id));
        if (unused.length)
          tx.delete(newsItemsV6)
            .where(
              inArray(
                newsItemsV6.id,
                unused.map((row) => row.id),
              ),
            )
            .run();
        stale
          .filter((row) => interacted.has(row.id))
          .forEach((row, index) => {
            tx.update(newsItemsV6)
              .set({ rank: items.length + index + 1 })
              .where(eq(newsItemsV6.id, row.id))
              .run();
          });
      }
      return true;
    },
    { behavior: "immediate" },
  );
  if (
    unavailable &&
    day === shanghaiDay() &&
    readCache(repo, generationKey) === generation
  ) {
    throw new NewsSourcesUnavailable(fetched.failedSources);
  }
  return { response: readNews(repo, day), published };
}

export async function refreshDailyNews(
  repo: Repository,
  input: RefreshInput = {},
) {
  return (await refreshNewsBatch(repo, input)).response;
}

export const refreshNews = refreshDailyNews;

export function needsMorningRefresh(
  current: Pick<
    NewsResponseV6,
    "generatedAt" | "day" | "items" | "lastCheckedAt"
  >,
  now = Date.now(),
) {
  const morning = Date.parse(current.day + "T06:00:00+08:00");
  return (
    current.day === shanghaiDay(now) &&
    now >= morning &&
    Date.parse(current.generatedAt) < morning &&
    (!current.lastCheckedAt ||
      Date.parse(current.lastCheckedAt) < morning ||
      now - Date.parse(current.lastCheckedAt) > 30 * 60000) &&
    current.items.filter(
      (item) =>
        item.publishedAt &&
        shanghaiDay(Date.parse(item.publishedAt)) < current.day,
    ).length >
      current.items.length / 2
  );
}

export async function getNews(
  repo: Repository,
  options: { day?: string; cachedOnly?: boolean } = {},
): Promise<NewsResponseV6> {
  const day = options.day ?? shanghaiDay();
  const current = readNews(repo, day);
  if (!options.cachedOnly && needsMorningRefresh(current)) {
    void refreshNews(repo, { day, automatic: true }).catch(() =>
      console.warn("晨间快报刷新失败"),
    );
  }
  if (
    day !== shanghaiDay() ||
    current.items.length > 0 ||
    readCache<NewsCacheMeta>(repo, "news:" + day)?.successful ||
    options.cachedOnly
  ) {
    return current;
  }
  try {
    return await refreshNews(repo, { day, automatic: true });
  } catch (error) {
    if (error instanceof NewsSourcesUnavailable) return readNews(repo, day);
    throw error;
  }
}

export {
  NEWS_SOURCES,
  buildNewsSourcesForResearch,
  classifyResearchDomains,
  extractResearchTopicTerms,
  fetchNewsCandidates,
  finalizeNewsCandidates,
  isExcludedNewsCandidate,
  classifyCandidate,
  classifyNewsKind,
  extractConferenceTag,
  isCommunityOrConference,
  parseCrossrefNews,
  parseHackerNews,
  parseOpenAlexNews,
  parseReddit,
  parseRedditRss,
  parseRssOrAtom,
  REDDIT_FALLBACK_URL,
  type DynamicNewsSource,
  type NewsCandidate,
  type NewsFetchResult,
  type NewsSource,
} from "./sources";
export {
  NEWS_CATEGORIES,
  buildDistillSystemPrompt,
  classifyNewsCategory,
  distillNews,
  distillNewsItems,
  fallbackDistillNews,
  type DistilledNewsItem,
  type DistillResult,
} from "./distill";
export {
  SERENDIPITY_DISCIPLINES,
  SERENDIPITY_FALLBACK_CATALOG,
  getDailySerendipity,
  matchesSerendipityDiscipline,
  parseCrossrefSerendipity,
  parseOpenAlexSerendipity,
  pickSerendipityCandidate,
  refreshDailySerendipity,
  saveSerendipityPaper,
  serendipityDisciplineForDay,
  serendipityPaperFromRow,
  serendipityResponse,
  serendipitySaveInput,
  serendipitySaveResponse,
  serendipityRefreshInput,
  type SerendipityCandidate,
  type SerendipityResponse,
} from "./serendipity";
