import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as db from "@/server/db";
import { seedPresetData } from "@/server/db/seed";
import { listDeadlines } from "@/server/deadlines";
import {
  DeadlineListSchema,
  ReleaseWatchSchema,
} from "@/server/deadlines/schemas";
import {
  aggregateSyncHealth,
  SyncHealthSchema,
} from "@/server/sync-health";
import {
  formatIssueStage,
  formatOverallStatus,
  formatSyncIssueLine,
  formatSyncTimestamp,
  formatTriggerLabel,
} from "@/components/settings/sync-health-card";
import {
  computeNextSlotRefreshDelayMs,
  formatNewsFreshness,
  SLOT_SYNC_GRACE_MS,
} from "@/components/pulse/pulse-view";
import {
  formatDeferredCountText,
  formatReleaseErrorStage,
  formatReleaseWatchStatus,
  RELEASE_ERROR_STAGE_LABELS,
  type ReleaseErrorStage,
} from "@/components/venues/deadlines-format";

const NOW = Date.parse("2026-12-22T21:30:00+08:00");

describe("Item 39 SyncHealth UI contract (real aggregateSyncHealth -> SyncHealthSchema)", () => {
  it("parses real aggregateSyncHealth healthy and degraded/error payloads through shared SyncHealthSchema", () => {
    const healthyRaw = aggregateSyncHealth(
      {
        scheduling: true,
        patrol: {
          enabled: true,
          times: ["08:00", "20:00"],
          timezone: "Asia/Shanghai",
        },
        job: {
          id: "job-1",
          kind: "fetch",
          status: "succeeded",
          payload: {
            stream: "latest",
            trigger: "auto",
            inserted: 4,
            failedVenues: [],
          },
          attempts: 1,
          runAt: "2026-12-22T12:00:00.000Z",
          lastError: null,
          createdAt: "2026-12-22T12:00:00.000Z",
          updatedAt: "2026-12-22T12:01:00.000Z",
        },
        successAt: "2026-12-22T12:01:00.000Z",
        nextPatrol: "2026-12-23T00:00:00.000Z",
        news: {
          sourcesChecked: ["hn", "qbitai"],
          failedSources: [],
          successful: true,
          lastCheckedAt: "2026-12-22T13:00:00.000Z",
          lastSuccessAt: "2026-12-22T13:00:00.000Z",
          contentUpdatedAt: "2026-12-22T13:00:00.000Z",
          staleReason: null,
          lastTrigger: "auto",
          sourceStats: [
            {
              sourceKey: "hn",
              rawCount: 10,
              parsedCount: 8,
              keptCount: 3,
              failed: false,
              lastNonEmptyAt: "2026-12-22T13:00:00.000Z",
            },
          ],
        },
        schedule: {
          enabled: true,
          slots: ["06:00", "12:00", "15:00", "18:00", "21:00"],
          timezone: "Asia/Shanghai",
          lastSlotRunAt: "2026-12-22T13:00:00.000Z",
          nextSlotAt: "2026-12-22T22:00:00.000Z",
        },
        serendipity: {
          day: "2026-12-22",
          token: "tok-ser-1",
          status: "succeeded",
          attempts: 1,
          trigger: "auto",
          lastAttemptAt: "2026-12-21T22:00:00.000Z",
          lastSuccessAt: "2026-12-21T22:01:00.000Z",
          nextRetryAt: null,
          leaseUntil: null,
          lastError: null,
        },
        paperAt: "2026-12-21T22:01:00.000Z",
        deadlines: {
          day: "2026-12-22",
          token: "tok-dl-1",
          status: "succeeded",
          attempts: 1,
          trigger: "auto",
          lastAttemptAt: "2026-12-22T00:00:00.000Z",
          lastSuccessAt: "2026-12-22T00:00:30.000Z",
          nextRetryAt: null,
          leaseUntil: null,
          lastError: null,
        },
        releases: {
          day: "2026-12-22",
          token: "tok-rel-1",
          status: "succeeded",
          attempts: 1,
          trigger: "auto",
          lastAttemptAt: "2026-12-22T00:00:00.000Z",
          lastSuccessAt: "2026-12-22T00:01:00.000Z",
          nextRetryAt: null,
          leaseUntil: null,
          lastError: null,
        },
        watches: [],
        backup: {
          autoEnabled: true,
          intervalHours: 24,
          maxSnapshots: 7,
          targetDir: "/tmp/drive",
          lastBackupAt: "2026-12-22T10:00:00.000Z",
          lastAutoAttemptAt: "2026-12-22T10:00:00.000Z",
          lastAutoSuccessAt: "2026-12-22T10:00:00.000Z",
          nextDueAt: "2026-12-23T10:00:00.000Z",
          lastStatus: "success",
          lastSummary: {
            backupAt: "2026-12-22T10:00:00.000Z",
            snapshot: "folio-2026-12-22.sqlite",
            dbBytes: 4096,
            sha256: "abc123",
            copiedPdfs: 0,
            skippedPdfs: 0,
            totalPdfs: 0,
            durationMs: 120,
          },
          lastError: null,
          skipReason: null,
          recentRuns: [
            {
              at: "2026-12-22T10:00:00.000Z",
              trigger: "auto",
              status: "success",
              summary: {
                backupAt: "2026-12-22T10:00:00.000Z",
                snapshot: "folio-2026-12-22.sqlite",
                dbBytes: 4096,
                sha256: "abc123",
                copiedPdfs: 0,
                skippedPdfs: 0,
                totalPdfs: 0,
                durationMs: 120,
              },
            },
          ],
        },
        downloads: {
          enabled: true,
          watching: true,
          lastAttemptAt: "2026-12-22T13:15:00.000Z",
          lastScanAt: "2026-12-22T13:15:00.000Z",
          nextScheduledAt: "2026-12-22T13:45:00.000Z",
          lastTrigger: "auto",
          reconnectAttempts: 0,
          lastError: null,
        },
      },
      NOW,
    );

    const healthy = SyncHealthSchema.parse(healthyRaw);
    expect(healthy.overall).toBe("healthy");
    expect(healthy.modules.map((m) => m.id)).toEqual([
      "patrol",
      "news",
      "serendipity",
      "deadlines",
      "backup",
      "downloads",
    ]);
    expect(formatOverallStatus(healthy.overall)).toBe("运行正常");

    // Degraded + error scenario with release watch errorStage + deferredCount + backup mount failure
    const errorRaw = aggregateSyncHealth(
      {
        scheduling: true,
        patrol: {
          enabled: true,
          times: ["08:00"],
          timezone: "Asia/Shanghai",
        },
        nextPatrol: "2026-12-23T00:00:00.000Z",
        news: {
          sourcesChecked: ["hn"],
          failedSources: ["hn"],
          successful: false,
          lastCheckedAt: "2026-12-22T13:20:00.000Z",
          lastSuccessAt: "2026-12-22T04:00:00.000Z",
          staleReason: "来源暂不可用",
          lastTrigger: "manual",
        },
        schedule: {
          enabled: true,
          slots: ["06:00", "12:00", "21:00"],
          timezone: "Asia/Shanghai",
          lastSlotRunAt: "2026-12-22T04:00:00.000Z",
          nextSlotAt: "2026-12-22T22:00:00.000Z",
        },
        serendipity: null,
        deadlines: null,
        releases: null,
        watches: [
          {
            id: "CLIM",
            watch: {
              status: "error",
              errorStage: "primary",
              deferredCount: 3,
              lastCheckedAt: "2026-12-22T12:00:00.000Z",
              lastSyncedAt: null,
              acceptedTotal: 0,
              matchedCount: 0,
              importedCount: 0,
              sourceUsed: "dblp",
              note: "DBLP 限流",
              enabled: true,
              lastTrigger: "manual",
            },
          },
        ],
        backup: {
          autoEnabled: true,
          intervalHours: 24,
          maxSnapshots: 7,
          targetDir: "/tmp/missing",
          lastBackupAt: null,
          lastAutoAttemptAt: "2026-12-22T10:00:00.000Z",
          lastAutoSuccessAt: null,
          nextDueAt: "2026-12-23T10:00:00.000Z",
          lastStatus: "error",
          lastSummary: null,
          lastError: "目录未挂载",
          skipReason: "目标目录未挂载",
          recentRuns: [],
        },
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
      NOW,
    );

    const parsedError = SyncHealthSchema.parse(errorRaw);
    expect(parsedError.overall).toBe("error");
    expect(formatOverallStatus(parsedError.overall)).toBe("存在异常");

    const deadlinesMod = parsedError.modules.find((m) => m.id === "deadlines")!;
    expect(deadlinesMod.status).toBe("degraded");
    expect(deadlinesMod.issues.some((i) => i.target === "CLIM" && i.stage === "primary")).toBe(true);
    expect(formatSyncIssueLine(deadlinesMod.issues[0]!)).toBe(
      "CLIM · 主源查询 · 公开论文检查失败",
    );

    const downloadsMod = parsedError.modules.find((m) => m.id === "downloads")!;
    expect(downloadsMod.status).toBe("idle");
  });

  it("formats Shanghai timestamps, trigger labels, and issue stages clearly", () => {
    expect(
      formatSyncTimestamp("2026-12-22T13:26:00.000Z", NOW),
    ).toBe("21:26");
    expect(
      formatSyncTimestamp("2026-12-22T13:45:00.000Z", NOW, {
        includeTodayPrefix: true,
      }),
    ).toBe("今日 21:45");
    expect(
      formatSyncTimestamp("2026-12-23T00:00:00.000Z", NOW, {
        includeTodayPrefix: true,
      }),
    ).toBe("明日 08:00");
    expect(
      formatSyncTimestamp("2026-12-21T10:00:00.000Z", NOW),
    ).toBe("昨日 18:00");
    expect(formatSyncTimestamp(null, NOW)).toBe("—");

    expect(formatTriggerLabel("auto")).toBe("自动");
    expect(formatTriggerLabel("manual")).toBe("手动");
    expect(formatTriggerLabel(null)).toBeNull();
    expect(formatIssueStage("fallback")).toBe("备源查询");
    expect(formatIssueStage("custom_stage")).toBe("custom_stage");
  });
});

describe("Item 39 /pulse scheduled slot timer & freshness formatting", () => {
  const slots = ["06:00", "12:00", "15:00", "18:00", "21:00"];

  it("schedules 45s after the next upcoming Shanghai slot and rolls cleanly across slots and days", () => {
    // 11:59:00+08:00 -> targets 12:00:45+08:00 (105s away)
    const beforeNoon = Date.parse("2026-12-22T11:59:00+08:00");
    expect(computeNextSlotRefreshDelayMs(slots, beforeNoon)).toBe(
      60_000 + SLOT_SYNC_GRACE_MS,
    );

    // 12:00:10+08:00 (inside the 45s grace window) -> still waits 35s for 12:00:45+08:00
    const insideGrace = Date.parse("2026-12-22T12:00:10+08:00");
    expect(computeNextSlotRefreshDelayMs(slots, insideGrace)).toBe(35_000);

    // 12:00:45+08:00 (just fired) -> advances to 15:00:45+08:00 (exactly 3 hours)
    const rightAfterFire = Date.parse("2026-12-22T12:00:45+08:00");
    expect(computeNextSlotRefreshDelayMs(slots, rightAfterFire)).toBe(
      3 * 3_600_000,
    );

    // 21:05:00+08:00 (past last slot of day) -> rolls to tomorrow 06:00:45+08:00
    const lateNight = Date.parse("2026-12-22T21:05:00+08:00");
    const expectedTomorrow =
      Date.parse("2026-12-23T06:00:00+08:00") + SLOT_SYNC_GRACE_MS - lateNight;
    expect(computeNextSlotRefreshDelayMs(slots, lateNight)).toBe(
      expectedTomorrow,
    );

    // Invalid or empty slots return null
    expect(computeNextSlotRefreshDelayMs([], beforeNoon)).toBeNull();
    expect(computeNextSlotRefreshDelayMs(["invalid", "25:99"], beforeNoon)).toBeNull();
  });

  it("separates content update time from check time only when >5 minutes apart", () => {
    // Content updated at 18:05+08:00, checked 30s ago at 21:29:30+08:00
    const separatedJustNow = formatNewsFreshness(
      {
        generatedAt: "2026-12-22T10:05:00.000Z",
        contentUpdatedAt: "2026-12-22T10:05:00.000Z",
        lastCheckedAt: "2026-12-22T13:29:30.000Z",
        staleReason: "暂无新入选文章",
        itemCount: 8,
      },
      NOW,
    );
    expect(separatedJustNow).toEqual({
      summaryText: "内容更新 18:05 · 刚刚检查 · 精选 8 条",
      staleReason: "暂无新入选文章",
      separated: true,
    });

    // Content updated at 18:05+08:00, last checked at 21:00+08:00 (30 min before NOW)
    const separatedEarlier = formatNewsFreshness(
      {
        generatedAt: "2026-12-22T10:05:00.000Z",
        contentUpdatedAt: "2026-12-22T10:05:00.000Z",
        lastCheckedAt: "2026-12-22T13:00:00.000Z",
        staleReason: null,
        itemCount: 6,
      },
      NOW,
    );
    expect(separatedEarlier).toEqual({
      summaryText: "内容更新 18:05 · 21:00 检查 · 精选 6 条",
      staleReason: null,
      separated: true,
    });

    // Consistent timestamps (diff <= 5 min) stay minimal with a single time
    const consistent = formatNewsFreshness(
      {
        generatedAt: "2026-12-22T13:26:00.000Z",
        contentUpdatedAt: "2026-12-22T13:26:00.000Z",
        lastCheckedAt: "2026-12-22T13:28:00.000Z",
        staleReason: null,
        itemCount: 5,
      },
      NOW,
    );
    expect(consistent).toEqual({
      summaryText: "更新于 21:26 · 精选 5 条",
      staleReason: null,
      separated: false,
    });
  });
});

describe("Item 39 /venues deadlines errorStage & deferredCount formatting", () => {
  let repo: db.Repository;

  beforeEach(() => {
    repo = db.openRepository(":memory:");
    vi.spyOn(db, "repository").mockReturnValue(repo);
  });

  afterEach(() => {
    repo.close();
    vi.restoreAllMocks();
  });

  it("translates all six ReleaseWatchSchema errorStage values and formats deferred counts", () => {
    const expectedStages: Record<ReleaseErrorStage, string> = {
      index: "索引拉取",
      primary: "主源查询",
      fallback: "备源查询",
      parse: "数据解析",
      score: "相关性评分",
      import: "入库写入",
    };

    expect(RELEASE_ERROR_STAGE_LABELS).toEqual(expectedStages);
    for (const [stage, label] of Object.entries(expectedStages)) {
      const watch = ReleaseWatchSchema.parse({
        status: "error",
        errorStage: stage,
        deferredCount: 0,
        lastCheckedAt: "2026-12-22T12:00:00.000Z",
        lastSyncedAt: null,
        acceptedTotal: 0,
        matchedCount: 0,
        importedCount: 0,
        sourceUsed: null,
        note: "超时可重试",
        enabled: true,
      });
      expect(formatReleaseErrorStage(watch.errorStage)).toBe(label);
    }

    expect(formatReleaseErrorStage(undefined)).toBeNull();
    expect(formatDeferredCountText(0)).toBeNull();
    expect(formatDeferredCountText(undefined)).toBeNull();
    expect(formatDeferredCountText(4)).toBe("另有 4 篇高相关待下轮自动推送");
  });

  it("surfaces errorStageLabel and deferredHint from real listDeadlines items", () => {
    seedPresetData(repo);
    const { items } = DeadlineListSchema.parse(
      listDeadlines(repo, { id: "iclr-2027" }, NOW),
    );
    const base = items[0]!;

    const errorItem = {
      ...base,
      releaseWatch: ReleaseWatchSchema.parse({
        ...base.releaseWatch,
        status: "error",
        errorStage: "fallback",
        deferredCount: 0,
        note: "DBLP 返回 202，回退 Crossref 超时",
      }),
    };
    const errorView = formatReleaseWatchStatus(errorItem, NOW);
    expect(errorView.label).toBe("探测异常（可重试）");
    expect(errorView.tone).toBe("error");
    expect(errorView.errorStageLabel).toBe("备源查询");
    expect(errorView.deferredHint).toBeNull();
    expect(errorView.note).toBe("DBLP 返回 202，回退 Crossref 超时");

    const deferredItem = {
      ...base,
      releaseWatch: ReleaseWatchSchema.parse({
        ...base.releaseWatch,
        status: "awaiting_public_list",
        deferredCount: 7,
        note: "受每日导入上限保护，其余高相关论文将自动续推",
      }),
    };
    const deferredView = formatReleaseWatchStatus(deferredItem, NOW);
    expect(deferredView.errorStageLabel).toBeNull();
    expect(deferredView.deferredHint).toBe("另有 7 篇高相关待下轮自动推送");
  });
});
