import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { sql } from "drizzle-orm";
import { seedTestWorkspace } from "./fixtures/workspace";
import {
  newsItemsV6,
  dailySerendipity,
  venues,
  jobs,
} from "@/server/db/schema";
import { dblpConnector } from "@/server/connectors/dblp";
import * as crossref from "@/server/connectors/crossref";
import { openAlexConnector } from "@/server/connectors/openalex";
import { runPatrolTick, triggerPatrol } from "@/server/pipeline/scheduler";
import { createNewsFeedFetcher } from "@/server/news/fetch";
import * as feeds from "@/server/news/sources";
import { getNews, refreshDailyNews, refreshNewsBatch } from "@/server/news";
import * as serendipity from "@/server/news/serendipity";
import { runSerendipityTick } from "@/server/news/scheduler";
import { writeCache } from "@/server/social/cache";
import {
  checkScheduledBackup,
  readBackupHealth,
  runBackup,
} from "@/server/backup";
import {
  startDownloadsWatcher,
  resetDownloadsBridgeForTests,
  downloadsHealth,
} from "@/server/publishers/downloads-bridge";
import { GET } from "@/app/api/sync/health/route";
import { SyncHealthSchema } from "@/server/sync-health";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as db from "@/server/db";
import * as calendar from "@/server/deadlines";
import * as releases from "@/server/deadlines/release-watcher";
import { runDeadlineTick, dailyState } from "@/server/pipeline/scheduler";

const now = Date.parse("2026-12-22T00:00:00Z");
const retry = 30 * 60_000;
let root: string;
let repo: db.Repository;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "folio-hardening-"));
  vi.stubEnv("FOLIO_DATA_DIR", root);
  vi.stubEnv("FOLIO_CLOUD_STORAGE_DIR", join(root, "cloud"));
  vi.stubEnv("FOLIO_DB_PATH", join(root, "empty.db"));
  repo = db.openRepository(":memory:");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  vi.stubGlobal(
    "fetch",
    vi.fn().mockRejectedValue(Error("unexpected network")),
  );
});
afterEach(() => {
  resetDownloadsBridgeForTests();
  repo.close();
  rmSync(root, { recursive: true, force: true });
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("leases independent daily tasks and retries failures only after backoff", async () => {
  const sync = vi
    .spyOn(calendar, "syncDeadlines")
    .mockRejectedValueOnce(Error("secret"))
    .mockResolvedValue({ updated: 0, failed: [] });
  const release = vi
    .spyOn(releases, "checkReleases")
    .mockResolvedValue({ items: [] });
  await Promise.all([runDeadlineTick(repo), runDeadlineTick(repo)]);
  expect(dailyState(repo, "deadlines")).toMatchObject({
    status: "error",
    attempts: 1,
    lastSuccessAt: null,
  });
  expect(dailyState(repo, "releases")?.status).toBe("succeeded");
  await runDeadlineTick(repo, now + retry - 1);
  expect(sync).toHaveBeenCalledTimes(1);
  await runDeadlineTick(repo, now + retry);
  expect(sync).toHaveBeenCalledTimes(2);
  expect(release).toHaveBeenCalledTimes(1);
  expect(dailyState(repo, "deadlines")?.status).toBe("succeeded");
});

it("reclaims expired leases and fences stale completions", async () => {
  const pending = Promise.withResolvers<{
    updated: number;
    failed: string[];
  }>();
  const sync = vi
    .spyOn(calendar, "syncDeadlines")
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValue({ updated: 0, failed: [] });
  const first = runDeadlineTick(repo, now);
  await vi.waitFor(() => expect(sync).toHaveBeenCalledOnce());
  await runDeadlineTick(repo, now + retry);
  pending.reject(Error("late"));
  await first;
  expect(dailyState(repo, "deadlines")).toMatchObject({
    attempts: 2,
    status: "succeeded",
  });
});

it("records the initiator and explicit partial metrics for queued patrols", () => {
  const automatic = runPatrolTick(repo)!;
  expect(repo.db.select().from(jobs).get()?.payload).toMatchObject({
    trigger: "auto",
    failedVenueNames: [],
    failedVenueCount: 0,
    llmFailedBatches: 0,
  });
  repo.db.delete(jobs).run();
  const manual = triggerPatrol(repo);
  expect(manual.jobId).not.toBe(automatic.jobId);
  expect(repo.db.select().from(jobs).get()?.payload.trigger).toBe("manual");
});

it("cuts over from DBLP 202 to a fresh Crossref budget, redacts failures and only retries unfinished targets", async () => {
  seedTestWorkspace(repo);
  const keep = repo
    .listVenues()
    .filter((v) => ["CLIM", "ICDM"].includes(v.abbr));
  repo.db.update(venues).set({ enabled: false }).run();
  for (const v of keep)
    repo.db
      .update(venues)
      .set({ enabled: true })
      .where(sql`id=${v.id}`)
      .run();
  const primary = vi
    .spyOn(dblpConnector, "fetchCandidates")
    .mockRejectedValue(Error("HTTP 202 token=secret"));
  const fallback = vi
    .spyOn(crossref, "fetchCrossrefVenueSweep")
    .mockImplementation(async (v) => {
      if (v.abbr === "CLIM") throw Error("timeout https://secret");
      return {
        candidates: [],
        scanned: 0,
        totalReported: 0,
        partial: false,
        error: undefined,
      };
    });
  vi.spyOn(calendar, "syncDeadlines").mockResolvedValue({
    updated: 0,
    failed: [],
  });
  const log = vi.spyOn(console, "warn").mockImplementation(() => {});
  await runDeadlineTick(repo);
  expect(dailyState(repo, "releases")?.status).toBe("partial");
  const failed = releases
    .releaseStatus(repo)
    .items.find((item) => item.id === "clim-2026")!;
  expect(failed).toMatchObject({ status: "error", errorStage: "fallback" });
  expect(failed.note).toMatch(/DBLP.*202.*Crossref.*超时/);
  expect(JSON.stringify([failed.note, log.mock.calls])).not.toContain("secret");
  expect(primary.mock.calls[0][0].signal).not.toBe(
    fallback.mock.calls[0][1].signal,
  );
  fallback.mockClear();
  await runDeadlineTick(repo, now + retry);
  expect(fallback.mock.calls.map(([v]) => v.abbr)).toEqual(["CLIM"]);
  await runDeadlineTick(repo, now + 2 * retry);
  await runDeadlineTick(repo, now + 3 * retry);
  expect(fallback).toHaveBeenCalledTimes(2);
  expect(dailyState(repo, "releases")).toMatchObject({
    attempts: 3,
    nextRetryAt: null,
  });
  expect(
    calendar.listDeadlines(repo, { id: "clim-2026" }, Date.parse("2027-08-01"))
      .items[0].releaseWatch.status,
  ).toBe("error");
});

it("keeps an unconsumed journal window open across the 5/15 caps and drains it the next day", async () => {
  seedTestWorkspace(repo);
  const venue = repo.listVenues().find((v) => v.abbr === "JCM")!;
  const id = "journal-" + venue.id;
  const primary = vi
    .spyOn(openAlexConnector, "fetchCandidates")
    .mockResolvedValue(
      Array.from({ length: 18 }, (_, i) => ({
        title: "Information retrieval for participants " + i,
        abstract:
          "We conducted randomized experiments with participant responses on learning datasets to predict participant performance and accuracy.",
        uniqueKey: "title:paper" + i,
        authors: ["Alice"],
        rawSource: "openalex",
        publishedAt: "2026-12-15",
        venueSourceId: String(venue.connectorConfig.sourceId),
        externalUrl: "https://example.org/" + i,
      })),
    );
  for (const count of [5, 5, 5, 0]) {
    const result = await releases.checkReleases(repo, { id });
    expect(result?.items[0]).toMatchObject({
      status: "awaiting_public_list",
      lastSyncedAt: null,
      importedCount: count,
    });
  }
  expect(repo.listRadar()).toHaveLength(15);
  const next = await releases.checkReleases(repo, { id }, now + 86400000);
  expect(next?.items[0]).toMatchObject({
    status: "synced",
    deferredCount: 0,
    importedCount: 3,
  });
  expect(primary.mock.calls.at(-1)?.[0].since).toBe("2026-12-15");
  expect(repo.listRadar()).toHaveLength(18);
});

it("serializes each host, observes Retry-After once and never bursts the queue", async () => {
  vi.useRealTimers();
  vi.useFakeTimers({ now });
  const times: number[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      times.push(Date.now() - now);
      if (times.length === 1)
        return new Response("", {
          status: 429,
          headers: { "Retry-After": "2" },
        });
      return new Response("ok");
    }),
  );
  const client = createNewsFeedFetcher({ NODE_ENV: "test" });
  const both = Promise.all(
    ["a", "b"].map((path) =>
      client.text("https://test.invalid/" + path, {}, 5000),
    ),
  );
  await vi.advanceTimersByTimeAsync(3200);
  expect(await both).toEqual(["ok", "ok"]);
  expect(times).toEqual([0, 2000, 3200]);
  client.close();
});

it("refreshes pre-dawn old stories in the background and preserves content time on empty selection", async () => {
  const day = db.shanghaiDay(now);
  const early = new Date(now - 4 * 3600000).toISOString();
  repo.db
    .insert(newsItemsV6)
    .values({
      id: "one",
      day,
      headlineZh: "OpenAI 发布工具调用模型权重",
      summaryZh: "公告公布了测试方法和可以复核的结果。",
      category: "模型与架构",
      sourceName: "测试",
      sourceUrl: "https://example.org/one",
      publishedAt: "2026-12-21T12:00:00Z",
      createdAt: early,
    })
    .run();
  writeCache(
    repo,
    "news:" + day,
    { generatedAt: early, successful: true, contentUpdatedAt: early },
    86400000,
  );
  const fetcher = vi
    .spyOn(feeds, "fetchNewsCandidates")
    .mockResolvedValue({
      candidates: [],
      sourcesChecked: ["测试"],
      failedSources: [],
      sourceIssues: [],
      sourceStats: [],
    });
  await getNews(repo, { cachedOnly: true });
  expect(fetcher).not.toHaveBeenCalled();
  expect((await getNews(repo)).items).toHaveLength(1);
  expect(fetcher).toHaveBeenCalledOnce();
  await refreshNewsBatch(repo);
  const result = await refreshDailyNews(repo);
  expect(result).toMatchObject({
    contentUpdatedAt: early,
    lastCheckedAt: new Date(now).toISOString(),
    staleReason: "暂无新入选文章",
  });
  expect(result.items).toHaveLength(1);
});

it("pre-generates one original daily paper from 06:00 after a failed attempt", async () => {
  const pick = vi
    .spyOn(serendipity, "getDailySerendipity")
    .mockRejectedValueOnce(Error("offline"));
  const six = now - 7200000;
  await runSerendipityTick(repo, six - 1);
  expect(pick).not.toHaveBeenCalled();
  await runSerendipityTick(repo, six);
  expect(dailyState(repo, "serendipity")?.status).toBe("error");
  await Promise.all([
    runSerendipityTick(repo, six + retry),
    runSerendipityTick(repo, six + retry),
  ]);
  await runSerendipityTick(repo, now);
  expect(pick).toHaveBeenCalledTimes(2);
  expect(dailyState(repo, "serendipity")?.status).toBe("succeeded");
  expect(repo.db.select().from(dailySerendipity).all()).toHaveLength(1);
});

it("persists an offline backup target and distinguishes automatic and manual attempts", async () => {
  writeFileSync(
    join(root, "backup-config.json"),
    JSON.stringify({
      autoEnabled: true,
      targetDir: join(root, "missing", "Folio-Backups"),
    }),
  );
  await checkScheduledBackup();
  expect(await readBackupHealth()).toMatchObject({
    lastAutoAttemptAt: new Date(now).toISOString(),
    lastAutoSuccessAt: null,
    skipReason: expect.stringContaining("挂载"),
    recentRuns: [{ trigger: "auto", status: "error" }],
  });
  await expect(runBackup()).rejects.toThrow();
  expect((await readBackupHealth()).recentRuns[0].trigger).toBe("manual");
});

it("reconnects a missing or failed watcher and performs a read-only periodic scan", async () => {
  vi.useRealTimers();
  vi.useFakeTimers({
    now,
    toFake: [
      "Date",
      "setInterval",
      "setTimeout",
      "clearTimeout",
      "clearInterval",
    ],
  });
  const dir = join(root, "downloads");
  await startDownloadsWatcher(repo, { dir });
  expect(downloadsHealth().reconnectAttempts).toBe(1);
  mkdirSync(dir);
  writeFileSync(join(dir, "untouched.pdf"), "unchanged");
  await vi.advanceTimersByTimeAsync(30000);
  expect(downloadsHealth().watching).toBe(true);
  const bridge = globalThis as typeof globalThis & {
    folioDownloadsBridge: { watcher: import("node:fs").FSWatcher };
  };
  bridge.folioDownloadsBridge.watcher.emit("error", Error("offline"));
  expect(downloadsHealth().watching).toBe(false);
  await vi.advanceTimersByTimeAsync(30000);
  expect(downloadsHealth().watching).toBe(true);
  const previous = downloadsHealth().lastScanAt;
  await vi.advanceTimersByTimeAsync(15 * 60000);
  expect(downloadsHealth().lastScanAt).not.toBe(previous);
  expect(readFileSync(join(dir, "untouched.pdf"), "utf8")).toBe("unchanged");
  resetDownloadsBridgeForTests();
});

it("serves six validated modules without writes, network, lazy initialization or secret disclosure", async () => {
  vi.spyOn(db, "existingRepository").mockReturnValue(repo);
  vi.spyOn(db, "repository").mockImplementation(() => {
    throw Error("must not initialize");
  });
  writeCache(
    repo,
    "news:lastCheck",
    {
      failedSources: Array(9).fill("https://secret.invalid"),
      successful: false,
    },
    86400000,
  );
  repo.db.run(sql`PRAGMA query_only=ON`);
  const before = performance.now();
  const response = await GET();
  const elapsed = performance.now() - before;
  expect(response.status).toBe(200);
  const result = SyncHealthSchema.parse(await response.json());
  expect(result.modules.map((m) => m.id)).toEqual([
    "patrol",
    "news",
    "serendipity",
    "deadlines",
    "backup",
    "downloads",
  ]);
  expect(result.overall).toBe("error");
  expect(result.modules[1].issues).toHaveLength(5);
  expect(JSON.stringify(result)).not.toContain("secret");
  expect(fetch).not.toHaveBeenCalled();
  console.info("GET health (ms)", elapsed);
});

it.each(["OAJ", "EMAT", "TAC"])(
  "recovers %s via a verified OpenAlex ISSN feed",
  async (abbr) => {
    seedTestWorkspace(repo);
    const venue = repo.listVenues().find((v) => v.abbr === abbr)!;
    const issn = crossref.journalIssnsFor(abbr)[0];
    vi.spyOn(openAlexConnector, "fetchCandidates").mockRejectedValue(
      Error("HTTP 502"),
    );
    const backup = vi
      .spyOn(crossref, "fetchCrossrefVenueSweep")
      .mockRejectedValue(Error("HTTP 404"));
    const work = {
      title: "Information retrieval for participants",
      publication_date: "2026-12-21",
      publication_year: 2026,
      id: "https://openalex.org/W123",
      primary_location: { source: { issn: [issn] } },
    };
    const http = vi.fn(async () =>
      Response.json({
        results: [
          work,
          { ...work, primary_location: { source: { issn: ["0000-0000"] } } },
        ],
      }),
    );
    vi.stubGlobal("fetch", http);
    const result = await releases.checkReleases(repo, {
      id: "journal-" + venue.id,
    });
    expect(result?.items[0]).toMatchObject({
      sourceUsed: "openalex-issn",
      acceptedTotal: 1,
      status: "synced",
    });
    expect(http).toHaveBeenCalledWith(
      expect.stringContaining(issn),
      expect.anything(),
    );
    expect(backup).toHaveBeenCalledTimes(abbr === "OAJ" ? 0 : 1);
  },
);

it("uses empty-feed fallback and counts raw, parsed and selected rows", async () => {
  vi.useRealTimers();
  vi.useFakeTimers({ now });
  const rss =
    "<rss><channel><item><title>DeepSeek 发布新推理模型</title><link>https://example.org/story</link><description>公告公布了测试方法和可以复核的结果。</description><pubDate>" +
    new Date(now).toUTCString() +
    "</pubDate></item></channel></rss>";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url === feeds.REDDIT_FALLBACK_URL) return new Response(rss);
      const source = feeds.NEWS_SOURCES.find((s) => s.url === url);
      if (source?.kind === "papers") return Response.json([]);
      if (source?.kind === "hn") return Response.json({ hits: [] });
      return new Response("<rss><channel></channel></rss>");
    }),
  );
  const pending = feeds.fetchNewsCandidates();
  await vi.advanceTimersByTimeAsync(15000);
  const result = await pending;
  expect(
    result.sourceStats.find((s) => s.sourceKey === "reddit-ml"),
  ).toMatchObject({
    rawCount: 1,
    parsedCount: 1,
    keptCount: 1,
    lastNonEmptyAt: new Date(now).toISOString(),
  });
  expect(
    result.sourceStats.find((s) => s.sourceKey === "qbitai"),
  ).toMatchObject({
    rawCount: 0,
    parsedCount: 0,
    keptCount: 0,
    lastNonEmptyAt: null,
  });
});
