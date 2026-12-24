import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as radarGet } from "@/app/api/radar/route";
import { formatIngestedFreshness } from "@/components/triage/publication";
import {
  fetchCrossrefVenueSweep,
} from "@/server/connectors/crossref";
import {
  fetchOpenAlexBatchBySources,
  openAlexConnector,
  OpenAlexQuotaError,
} from "@/server/connectors/openalex";
import * as db from "@/server/db";
import { jobs, venues } from "@/server/db/schema";
import { seedTestWorkspace } from "./fixtures/workspace";
import * as calendar from "@/server/deadlines";
import * as releases from "@/server/deadlines/release-watcher";
import {
  evaluateRadarJobFailure,
  getJob,
  runInline,
} from "@/server/pipeline/job-runner";
import {
  checkNetworkPreflight,
  setNetworkPreflightForTests,
} from "@/server/pipeline/network-preflight";
import {
  PATROL_FAILURE_RETRY_MS,
  PATROL_MAX_SLOT_CATCHUPS,
  PATROL_PREFLIGHT_RETRY_MS,
  recordPatrolJobSettlement,
} from "@/server/pipeline/patrol-state";
import {
  isNetworkDisconnectError,
  openAlexByIssn,
  publicError,
  venueError,
} from "@/server/pipeline/radar-sync";
import {
  dailyNetworkDeferred,
  getPatrolConfig,
  getPatrolState,
  getPatrolStatus,
  runDeadlineTick,
  runScheduledPatrolTick,
} from "@/server/pipeline/scheduler";
import { aggregateSyncHealth, SyncHealthSchema } from "@/server/sync-health";
import { directionInput, venueInput } from "@/shared";

let root: string;
let repo: db.Repository;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "folio-item40-"));
  vi.stubEnv("FOLIO_DATA_DIR", root);
  vi.stubEnv("FOLIO_DB_PATH", ":memory:");
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  repo = db.openRepository(":memory:");
  vi.spyOn(db, "repository").mockReturnValue(repo);
});

afterEach(() => {
  setNetworkPreflightForTests(null);
  repo.close();
  rmSync(root, { recursive: true, force: true });
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Item 40-1: Patrol DarkWake preflight, majority failure protection & early-stop circuit breaker", () => {
  it("defers patrol & deadlines without enqueueing or locking slot when preflight is offline, then auto-catches up once online", async () => {
    const slot0802 = Date.parse("2026-12-23T08:02:07+08:00");
    let online = false;
    const probe = vi.fn(async () => ({
      ok: online,
      reason: online ? undefined : "network_offline",
      endpoint: online ? "api.crossref.org" : undefined,
      latencyMs: 12,
    }));

    // 1. Offline DarkWake at 08:02 -> must NOT enqueue job and must NOT lock 2026-12-23@08:00
    const deferredTicket = await runScheduledPatrolTick(repo, slot0802, {
      preflight: probe,
    });
    expect(deferredTicket).toBeNull();
    expect(probe).toHaveBeenCalledTimes(1);
    expect(repo.db.select().from(jobs).all()).toHaveLength(0);

    const deferredState = getPatrolState(repo);
    expect(deferredState.lastSlotKey).toBeNull();
    expect(deferredState.deferredReason).toBe("network_offline");
    expect(deferredState.deferredSlotKey).toBe("2026-12-23@08:00");
    expect(deferredState.nextRetryAt).toBe(
      new Date(slot0802 + PATROL_PREFLIGHT_RETRY_MS).toISOString(),
    );

    const statusOffline = getPatrolStatus(repo, slot0802);
    expect(statusOffline.lastSummary).toContain("休眠或断网");
    expect(statusOffline.nextPatrolAt).toBe(deferredState.nextRetryAt);

    // SyncHealth accurately distinguishes sleep/offline auto-catchup from permanent failure
    const healthOffline = SyncHealthSchema.parse(
      aggregateSyncHealth(
        {
          scheduling: true,
          patrol: getPatrolConfig(repo),
          patrolState: deferredState,
          nextPatrol: "2026-12-23T12:00:00.000Z",
          schedule: {
            enabled: true,
            slots: ["06:00"],
            timezone: "Asia/Shanghai",
            lastSlotRunAt: null,
            nextSlotAt: null,
          },
          serendipity: null,
          deadlines: null,
          releases: null,
          watches: [],
          backup: null,
          downloads: {
            enabled: false,
            watching: false,
            lastAttemptAt: null,
            lastScanAt: null,
            nextScheduledAt: undefined,
            lastTrigger: null,
            reconnectAttempts: 0,
            lastError: null,
          },
        },
        slot0802,
      ),
    );
    const patrolMod = healthOffline.modules.find((m) => m.id === "patrol")!;
    expect(patrolMod.status).toBe("degraded");
    expect(patrolMod.summary).toContain("休眠/断网");
    expect(patrolMod.summary).toContain("自动补跑");
    expect(patrolMod.nextScheduledAt).toBe(deferredState.nextRetryAt);

    // 2. Within 5-minute backoff window -> skips without re-probing
    const skipped = await runScheduledPatrolTick(repo, slot0802 + 2 * 60_000, {
      preflight: probe,
    });
    expect(skipped).toBeNull();
    expect(probe).toHaveBeenCalledTimes(1);

    // 3. Deadlines/releases also defer cleanly when offline without burning daily attempts
    const syncSpy = vi
      .spyOn(calendar, "syncDeadlines")
      .mockResolvedValue({ updated: 0, failed: [] });
    const releaseSpy = vi
      .spyOn(releases, "checkReleases")
      .mockResolvedValue({ items: [] });

    await runDeadlineTick(repo, slot0802, { preflight: probe });
    expect(syncSpy).not.toHaveBeenCalled();
    expect(releaseSpy).not.toHaveBeenCalled();
    expect(dailyNetworkDeferred(repo)?.deferredReason).toBe("network_offline");

    // 4. Mac wakes up & network comes online at +5 minutes -> both patrol and deadlines auto-catch up!
    online = true;
    const wakeupTime = slot0802 + PATROL_PREFLIGHT_RETRY_MS;
    const caughtUp = await runScheduledPatrolTick(repo, wakeupTime, {
      preflight: probe,
    });
    expect(caughtUp).not.toBeNull();
    expect(caughtUp?.stream).toBe("latest");
    expect(getPatrolState(repo).deferredReason).toBeNull();
    expect(getPatrolState(repo).activeSlotKey).toBe("2026-12-23@08:00");

    await runDeadlineTick(repo, wakeupTime, { preflight: probe });
    expect(syncSpy).toHaveBeenCalledTimes(1);
    expect(releaseSpy).toHaveBeenCalledTimes(1);
    expect(dailyNetworkDeferred(repo)).toBeNull();
  });

  it("never marks majority failure (82/83 or 0 scanned + >=10 failed) as succeeded and bounds automatic slot catchup to 3 retries", async () => {
    const failed82 = Array.from({ length: 82 }, (_, i) => ({
      id: `v-${i}`,
      abbr: `V${i}`,
      reason: "请求超时",
    }));
    const eval82 = evaluateRadarJobFailure({
      stream: "latest",
      totalVenues: 83,
      failedVenues: failed82,
      scanned: 0,
    });
    expect(eval82.error).toBeTruthy();
    expect(eval82.failureKind).toBe("zero_scanned_failed");

    const evalMajority = evaluateRadarJobFailure({
      stream: "latest",
      totalVenues: 10,
      failedVenues: failed82.slice(0, 5),
      scanned: 12,
    });
    expect(evalMajority.error).toBeTruthy();
    expect(evalMajority.failureKind).toBe("majority_failed");

    // Genuine minor partial failure (<50%) still succeeds with partial warning
    const evalMinorPartial = evaluateRadarJobFailure({
      stream: "latest",
      totalVenues: 83,
      failedVenues: failed82.slice(0, 3),
      scanned: 120,
    });
    expect(evalMinorPartial.error).toBeNull();

    // 1/2 venues failing in 2-venue small setup stays partial success (preserves existing partial semantics)
    const evalSmallPartial = evaluateRadarJobFailure({
      stream: "latest",
      totalVenues: 2,
      failedVenues: failed82.slice(0, 1),
      scanned: 2,
    });
    expect(evalSmallPartial.error).toBeNull();

    // Simulate slot failure -> 3 bounded retries at 15-minute intervals -> exhausted
    let now = Date.parse("2026-12-23T08:05:00+08:00");
    const onlineProbe = vi.fn(async () => ({
      ok: true,
      endpoint: "api.crossref.org",
      latencyMs: 5,
    }));
    // Use an isolated repository without venues so jobs fail immediately if executed,
    // or directly drive settlement transitions deterministically.
    const markJobFailed = (jobId: string, atMs: number) => {
      repo.db
        .update(jobs)
        .set({
          status: "failed",
          lastError: "超过半数学术源采集失败",
          updatedAt: new Date(atMs).toISOString(),
        })
        .where(sql`id = ${jobId}`)
        .run();
      recordPatrolJobSettlement(repo, {
        jobId,
        trigger: "auto",
        status: "failed",
        inserted: 0,
        failureKind: "majority_failed",
        nowMs: atMs,
      });
    };

    // Initial run fails -> schedules retry #1 (+15min), does NOT seal lastSlotKey
    const initial = await runScheduledPatrolTick(repo, now, {
      preflight: onlineProbe,
    });
    expect(initial).not.toBeNull();
    markJobFailed(initial!.jobId, now + 1000);
    expect(getPatrolState(repo).lastSlotKey).toBeNull();
    expect(getPatrolState(repo).nextRetryAt).toBe(
      new Date(now + 1000 + PATROL_FAILURE_RETRY_MS).toISOString(),
    );

    // Before 15 minutes -> no retry yet
    expect(
      await runScheduledPatrolTick(repo, now + 5 * 60_000, {
        preflight: onlineProbe,
      }),
    ).toBeNull();

    // Retries 1, 2, 3 execute after 15-minute backoff each
    for (let retry = 1; retry <= PATROL_MAX_SLOT_CATCHUPS; retry++) {
      now += PATROL_FAILURE_RETRY_MS + 2000;
      const ticket = await runScheduledPatrolTick(repo, now, {
        preflight: onlineProbe,
      });
      expect(ticket).not.toBeNull();
      expect(getPatrolState(repo).slotRetryCount).toBe(retry);
      markJobFailed(ticket!.jobId, now + 1000);
    }

    // After 3 catchup retries exhausted, nextRetryAt is null and no 4th retry fires for same slot
    expect(getPatrolState(repo).nextRetryAt).toBeNull();
    expect(
      await runScheduledPatrolTick(repo, now + PATROL_FAILURE_RETRY_MS + 5000, {
        preflight: onlineProbe,
      }),
    ).toBeNull();

    // Next scheduled slot (20:00) starts fresh and seals lastSlotKey upon success
    const evening = Date.parse("2026-12-23T20:01:00+08:00");
    const eveningTicket = await runScheduledPatrolTick(repo, evening, {
      preflight: onlineProbe,
    });
    expect(eveningTicket).not.toBeNull();
    repo.db
      .update(jobs)
      .set({ status: "succeeded", updatedAt: new Date(evening + 1000).toISOString() })
      .where(sql`id = ${eveningTicket!.jobId}`)
      .run();
    recordPatrolJobSettlement(repo, {
      jobId: eveningTicket!.jobId,
      trigger: "auto",
      status: "succeeded",
      inserted: 5,
      nowMs: evening + 1000,
    });
    expect(getPatrolState(repo).lastSlotKey).toBe("2026-12-23@20:00");
    expect(getPatrolState(repo).deferredReason).toBeNull();
  });

  it("early-stops collect() via circuit breaker on consecutive network disconnect errors instead of timing out all venues", async () => {
    repo.addDirection(
      directionInput.parse({
        name: "AIED",
        slug: "aied",
        keywords: ["information retrieval"],
      }),
    );
    // Add 20 distinct non-batched venues so each invokes fetchCandidates
    for (let i = 1; i <= 20; i++) {
      repo.addVenue(
        venueInput.parse({
          abbr: `NETV${i}`,
          fullName: `Network Test Venue ${i}`,
          kind: "conference",
          connectorType: "arxiv",
          connectorConfig: { categories: ["cs.AI"] },
        }),
      );
    }

    const calls: string[] = [];
    const offlineError = () => {
      const err = new TypeError("fetch failed");
      (err as TypeError & { cause?: unknown }).cause = { code: "ENOTFOUND" };
      return err;
    };
    expect(isNetworkDisconnectError(offlineError())).toBe(true);

    const result = await runInline(
      repo,
      { stream: "latest", useLlm: false, limit: 5 },
      {
        getConnector: () => ({
          type: "arxiv",
          validate: vi.fn(),
          fetchCandidates: vi.fn(async (input) => {
            calls.push(JSON.stringify(input.config));
            throw offlineError();
          }),
        }),
      },
    );

    // Circuit breaker must trip around 8 consecutive network errors and stop well before 20
    expect(calls.length).toBeGreaterThanOrEqual(8);
    expect(calls.length).toBeLessThan(15);
    expect(result.job.status).toBe("failed");
    expect(result.job.payload.abortedNetwork).toBe(true);
    expect(result.job.payload.failureKind).toBe("aborted_network");
    expect(getJob(repo, result.job.id)).toBeUndefined(); // runInline uses audit payload
  });

  it("tests live preflight helper fallback to offline when fetch rejects", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new TypeError("fetch failed")),
    );
    const offline = await checkNetworkPreflight({ timeoutMs: 200, force: true });
    expect(offline.ok).toBe(false);
    expect(offline.reason).toBe("network_offline");

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("{}", { status: 401 })),
    );
    const onlineEven401 = await checkNetworkPreflight({
      timeoutMs: 200,
      force: true,
    });
    expect(onlineEven401.ok).toBe(true);
  });
});

describe("Item 40-2: /triage fresh ingestion day first ordering & /backfill regression protection", () => {
  function insertPaper(spec: {
    id: string;
    stream: "latest" | "backfill";
    fetchedAt: string;
    publishedAt: string;
    score: number;
    directionId: string;
    arrivalTag?: string | null;
  }) {
    repo.db.run(sql`
      INSERT INTO radar_items (
        id, unique_key, title, ai_score, triage_status,
        published_at, fetched_at, external_url, matched_direction_ids_json, arrival_tag
      ) VALUES (
        ${spec.id},
        ${`title:${spec.id}`},
        ${`Paper ${spec.id}`},
        ${spec.score},
        'new',
        ${spec.publishedAt},
        ${spec.fetchedAt},
        ${`https://example.org/${spec.id}`},
        ${JSON.stringify([spec.directionId])},
        ${spec.arrivalTag ?? null}
      )
    `);
    repo.db.run(sql`
      INSERT INTO radar_entries (
        id, radar_item_id, stream, day, publication_date, score, recommend_reason,
        direction_ids_json, scholar_ids_json, classic, created_at, updated_at
      ) VALUES (
        ${`${spec.stream}-${spec.id}`},
        ${spec.id},
        ${spec.stream},
        ${spec.fetchedAt.slice(0, 10)},
        ${spec.publishedAt},
        ${spec.score},
        '测试推送',
        ${JSON.stringify([spec.directionId])},
        '[]',
        0,
        ${spec.fetchedAt},
        ${spec.fetchedAt}
      )
    `);
  }

  it("ranks newly ingested papers above older ones regardless of published_at, prioritizes arrivalTag within same day, pages stably, and preserves /backfill ordering", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse("2026-12-23T10:00:00+08:00"));

    const dirA = repo.addDirection(
      directionInput.parse({
        name: "Information Retrieval",
        slug: "kt",
        keywords: ["information retrieval"],
      }),
    );
    const dirB = repo.addDirection(
      directionInput.parse({
        name: "Graph Analysis",
        slug: "cd",
        keywords: ["graph analysis"],
      }),
    );

    // 1. Old ingested paper (12-19) with HIGHER score (95) & NEWER published_at (12-18)
    insertPaper({
      id: "old-1219-pub1218-s95",
      stream: "latest",
      fetchedAt: "2026-12-19T12:00:00.000Z", // 12-19 20:00 +08
      publishedAt: "2026-12-18",
      score: 95,
      directionId: dirA.id,
    });
    // 2. Yesterday ingested (12-22) with LOWER score (82) & OLDER published_at (12-16)
    insertPaper({
      id: "new-1222-pub1216-s82",
      stream: "latest",
      fetchedAt: "2026-12-22T12:00:00.000Z", // 12-22 20:00 +08
      publishedAt: "2026-12-16",
      score: 82,
      directionId: dirA.id,
    });
    // 3. Yesterday ingested (12-22) with higher score (91) & pub 12-17
    insertPaper({
      id: "new-1222-pub1217-s91",
      stream: "latest",
      fetchedAt: "2026-12-22T09:00:00.000Z", // 12-22 17:00 +08
      publishedAt: "2026-12-17",
      score: 91,
      directionId: dirA.id,
    });
    // 4. Yesterday ingested (12-22) WITH arrivalTag (新期 · JCAL 2026), score 78
    insertPaper({
      id: "new-1222-arrival-s78",
      stream: "latest",
      fetchedAt: "2026-12-22T10:00:00.000Z", // 12-22 18:00 +08
      publishedAt: "2026-12-15",
      score: 78,
      directionId: dirA.id,
      arrivalTag: "新期 · JCAL 2026",
    });
    // 5. UTC 12-22T16:30Z = Shanghai 12-23 00:30 (+8 hours crosses midnight!)
    insertPaper({
      id: "today-1223-shanghai-s80",
      stream: "latest",
      fetchedAt: "2026-12-22T16:30:00.000Z",
      publishedAt: "2026-12-14",
      score: 80,
      directionId: dirA.id,
    });

    const expectedOrder = [
      "today-1223-shanghai-s80",
      "new-1222-arrival-s78",
      "new-1222-pub1217-s91",
      "new-1222-pub1216-s82",
      "old-1219-pub1218-s95",
    ];

    const fullRes = await radarGet(
      new Request(
        "http://localhost/api/radar?stream=latest&status=new&curated=1&arrivalTag=1",
      ),
    );
    expect(fullRes.status).toBe(200);
    const fullItems = (await fullRes.json()) as Array<{
      id: string;
      arrivalTag?: string;
    }>;
    expect(fullItems.map((item) => item.id)).toEqual(expectedOrder);
    expect(fullItems[1]?.arrivalTag).toBe("新期 · JCAL 2026");

    // Verify cursor pagination (limit=2) yields exact same order with zero duplicates or gaps
    const pagedIds: string[] = [];
    let cursor: string | null = null;
    do {
      const res = await radarGet(
        new Request(
          `http://localhost/api/radar?stream=latest&status=new&curated=1&arrivalTag=1&limit=2${
            cursor ? `&cursor=${cursor}` : ""
          }`,
        ),
      );
      expect(res.status).toBe(200);
      const batch = (await res.json()) as Array<{ id: string }>;
      pagedIds.push(...batch.map((row) => row.id));
      const meta = JSON.parse(res.headers.get("X-Folio-Feed-Meta")!) as {
        nextCursor: string | null;
      };
      cursor = meta.nextCursor;
    } while (cursor);
    expect(pagedIds).toEqual(expectedOrder);

    // Verify /backfill keeps score + cross-direction interleaving completely unchanged
    insertPaper({
      id: "bf-old-s95-dirA",
      stream: "backfill",
      fetchedAt: "2026-12-01T00:00:00.000Z",
      publishedAt: "2024-06-01",
      score: 95,
      directionId: dirA.id,
    });
    insertPaper({
      id: "bf-old-s95-dirB",
      stream: "backfill",
      fetchedAt: "2026-12-01T00:00:00.000Z",
      publishedAt: "2024-06-01",
      score: 95,
      directionId: dirB.id,
    });
    insertPaper({
      id: "bf-new-s85-dirA",
      stream: "backfill",
      fetchedAt: "2026-12-23T01:00:00.000Z",
      publishedAt: "2024-07-01",
      score: 85,
      directionId: dirA.id,
    });

    const bfRes = await radarGet(
      new Request("http://localhost/api/radar?stream=backfill&status=new&curated=1"),
    );
    const bfItems = (await bfRes.json()) as Array<{ id: string }>;
    // Higher score (95) older backfill MUST stay above newer (85) backfill
    expect(bfItems.map((item) => item.id).slice(0, 2)).toEqual([
      "bf-old-s95-dirA",
      "bf-old-s95-dirB",
    ]);
    expect(bfItems[2]?.id).toBe("bf-new-s85-dirA");

    // Verify ingestion freshness label helper (Asia/Shanghai calendar days)
    const nowMs = Date.parse("2026-12-23T10:00:00+08:00");
    expect(formatIngestedFreshness("2026-12-22T16:30:00.000Z", nowMs)).toBe(
      "今日入库",
    );
    expect(formatIngestedFreshness("2026-12-22T12:00:00.000Z", nowMs)).toBe(
      "昨日入库",
    );
    expect(formatIngestedFreshness("2026-12-19T12:00:00.000Z", nowMs)).toBe(
      "12-19 入库",
    );
  });
});

describe("Item 40-3: OpenAlex API key injection, redaction, HTTP 401 fallback & Crossref optimization", () => {
  it("injects OPENALEX_API_KEY automatically and never leaks key in errors or logs", async () => {
    const secret = "fixture-" + "x".repeat(12);
    vi.stubEnv("OPENALEX_API_KEY", secret);

    const requestedUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        requestedUrls.push(String(input));
        throw new Error(`connect failed for ${String(input)}`);
      }),
    );

    await expect(
      openAlexConnector.fetchCandidates({
        config: { sourceId: "S4363608991" },
      }),
    ).rejects.toSatisfy((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      return !msg.includes(secret) && msg.includes("api_key=***");
    });

    expect(requestedUrls[0]).toContain(`api_key=${secret}`);
    expect(
      publicError(new Error(`failed https://api.openalex.org/works?api_key=${secret}&per_page=1`)),
    ).not.toContain(secret);
  });

  it("treats OpenAlex HTTP 401 as OpenAlexQuotaError with sanitized Chinese guidance and rapidly falls back to Crossref", async () => {
    vi.stubEnv("OPENALEX_API_KEY", "");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Unauthorized: daily budget $0.10 exceeded", { status: 401 })),
    );

    await expect(
      fetchOpenAlexBatchBySources(["S4363608991"], { since: "2026-12-01" }),
    ).rejects.toMatchObject({
      name: "OpenAlexQuotaError",
      status: 401,
      message: expect.stringContaining("OPENALEX_API_KEY"),
    });

    await expect(
      openAlexByIssn(
        ["0360-1315"],
        "2026-12-01",
        "2026-12-23",
        new AbortController().signal,
      ),
    ).rejects.toBeInstanceOf(OpenAlexQuotaError);

    expect(venueError("openalex", new OpenAlexQuotaError(401, false))).toContain(
      "OPENALEX_API_KEY",
    );

    // Release-watcher EMNLP 2026: OpenAlex 401 -> graceful Chinese message + immediate Crossref fallback
    seedTestWorkspace(repo);
    const emnlp = repo.listVenues().find((v) => v.abbr === "EMNLP")!;
    repo.db.update(venues).set({ enabled: false }).run();
    repo.db
      .update(venues)
      .set({ enabled: true })
      .where(sql`id = ${emnlp.id}`)
      .run();

    const fetchedHosts: string[] = [];
    const crossrefUrls: URL[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = new URL(String(input));
        fetchedHosts.push(url.hostname);
        if (url.hostname === "api.openalex.org") {
          return new Response("Unauthorized", { status: 401 });
        }
        if (url.hostname === "api.crossref.org") {
          crossrefUrls.push(url);
          return Response.json({
            message: {
              "total-results": 1,
              items: [
                {
                  DOI: "10.18653/v1/2026.emnlp-main.1",
                  title: ["Information Retrieval with Large Language Models"],
                  type: "proceedings-article",
                  "container-title": [
                    "Proceedings of the 2026 Conference on Empirical Methods in Natural Language Processing",
                  ],
                  issued: { "date-parts": [[2026, 11, 12]] },
                  abstract:
                    "We study information retrieval and query relevance on learning datasets with randomized evaluation.",
                },
              ],
            },
          });
        }
        // PaperCopilot / HF archive not available -> forces OpenAlex -> Crossref path
        return new Response("not found", { status: 404 });
      }),
    );

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await releases.checkReleases(repo, { id: "emnlp-2026" });
    const item = res?.items[0];
    expect(item).toBeDefined();
    expect(item!.sourceUsed).toBe("crossref");
    expect(item!.acceptedTotal).toBe(1);
    expect(item!.note).toContain("OpenAlex 共享额度受限(401)");
    expect(item!.note).toContain("OPENALEX_API_KEY");
    expect(fetchedHosts).toContain("api.openalex.org");
    expect(fetchedHosts).toContain("api.crossref.org");
    // Crossref fallback for EMNLP uses ACL prefix 10.18653 and type filter right away!
    expect(crossrefUrls[0]?.searchParams.get("filter")).toContain(
      "prefix:10.18653",
    );
    expect(crossrefUrls[0]?.searchParams.get("filter")).toContain(
      "type:proceedings-article",
    );
    expect(warnSpy).toHaveBeenCalled();
  });

  it("optimizes Crossref conference fallback with preferPrefix (AIED/ICDM/EMNLP), type filter, and 2-page zero-match early stop", async () => {
    seedTestWorkspace(repo);
    for (const [abbr, expectedPrefix] of [
      ["AIED", "10.1007"],
      ["ICDM", "10.1109"],
      ["EMNLP", "10.18653"],
    ] as const) {
      const venue = repo.listVenues().find((v) => v.abbr === abbr)!;
      const calls: URL[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string) => {
          const url = new URL(String(input));
          calls.push(url);
          // Return unrelated container items with huge total-results to test early stop
          return Response.json({
            message: {
              "total-results": 5000,
              items: Array.from({ length: 50 }, (_, idx) => ({
                DOI: `${expectedPrefix}/unrelated.${idx}`,
                title: [`Unrelated paper ${idx}`],
                type: "proceedings-article",
                "container-title": ["Totally Different Workshop Proceedings"],
                issued: { "date-parts": [[2026, 5, 1]] },
              })),
            },
          });
        }),
      );

      const page = await fetchCrossrefVenueSweep(venue, {
        fromDate: "2026-01-01",
        untilDate: "2026-12-31",
        rows: 50,
        maxPages: 5,
        preferPrefix: true,
      });

      // Very first request uses publisher DOI prefix + proceedings/chapter type filter
      expect(calls[0]?.searchParams.get("filter")).toContain(
        `prefix:${expectedPrefix}`,
      );
      expect(calls[0]?.searchParams.get("filter")).toContain(
        "type:proceedings-article",
      );
      // Stops after 2 zero-match pages per variant instead of burning all 5 pages per variant
      expect(calls.length).toBeLessThanOrEqual(6);
      expect(page.candidates).toEqual([]);
    }
  });
});
