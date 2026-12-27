import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import * as db from "@/server/db";
import { seedTestWorkspace } from "./fixtures/workspace";
import { GET as getRadarRoute } from "@/app/api/radar/route";
import { listDeadlines } from "@/server/deadlines";
import {
  DeadlineListSchema,
  TaggedRadarListSchema,
} from "@/server/deadlines/schemas";
import {
  radarEntries,
  radarItems,
  venueReleaseWatches,
} from "@/server/db/schema";
import {
  buildTimelineNodes,
  filterDeadlines,
  formatBeijingDate,
  formatCountdownBadge,
  formatRankBadge,
  formatReleaseWatchStatus,
  sortDeadlines,
  summarizeDeadlines,
} from "@/components/venues/deadlines-format";
import { resolveVenuesTab } from "@/components/venues/venues-view";

const NOW = Date.parse("2026-12-22T00:00:00+08:00");

let repo: db.Repository;

beforeEach(() => {
  repo = db.openRepository(":memory:");
  vi.spyOn(db, "repository").mockReturnValue(repo);
});

afterEach(() => {
  repo.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("deadlines UI contract against real listDeadlines output", () => {
  it("parses real listDeadlines output through shared DeadlineListSchema and builds Beijing timelines", () => {
    seedTestWorkspace(repo);
    const raw = listDeadlines(repo, { scope: "all" }, NOW);
    const parsed = DeadlineListSchema.parse(raw);

    expect(parsed.items.length).toBeGreaterThan(20);
    expect(parsed.stats.tracked).toBeGreaterThan(0);

    const iclr2027 = parsed.items.find((item) => item.id === "iclr-2027");
    expect(iclr2027).toBeDefined();
    expect(iclr2027!.ccfRank).toBe("A");
    expect(iclr2027!.isTracked).toBe(true);

    const nodes = buildTimelineNodes(iclr2027!.milestones, NOW);
    expect(nodes.length).toBe(6);

    const notificationNode = nodes.find((n) => n.type === "notification");
    expect(notificationNode).toMatchObject({
      label: "放榜通知",
      beijingDate: "2026-12-17",
      state: "past",
    });

    const conferenceNode = nodes.find((n) => n.type === "conference");
    expect(conferenceNode).toMatchObject({
      label: "会议召开",
      beijingDate: "2027-04-26",
      state: "next",
    });

    // Multi-round conference (KDD 2027) collapses cleanly to <= 6 horizontal nodes while preserving Round 2 upcoming submission.
    const kdd2027 = parsed.items.find((item) => item.id === "kdd-2027");
    expect(kdd2027).toBeDefined();
    const kddNodes = buildTimelineNodes(kdd2027!.milestones, NOW);
    expect(kddNodes.length).toBeLessThanOrEqual(6);
    const kddNext = kddNodes.find((n) => n.state === "next");
    expect(kddNext?.type).toBe("abstract");
    expect(kddNext?.beijingDate).toBe("2027-01-19");
  });

  it("formats CCF 7th edition & Other rank badges accurately from real data", () => {
    seedTestWorkspace(repo);
    const { items } = DeadlineListSchema.parse(
      listDeadlines(repo, { scope: "all" }, NOW),
    );

    const iclr = items.find((i) => i.id === "iclr-2027")!;
    const ijcai = items.find((i) => i.id === "ijcai-2027")!;
    const clim = {...ijcai,ccfNote:null,ccfRank:"N" as const,domainCore:true};

    expect(formatRankBadge(iclr)).toEqual({
      label: "CCF A",
      tone: "ccf-a",
      title: "CCF 第七版（2026-03）",
    });
    expect(formatRankBadge(ijcai)).toEqual({
      label: "CCF B",
      tone: "ccf-b",
      title: "CCF 第七版（2026-03）",
    });
    expect(formatRankBadge(clim)).toEqual({
      label: "优先来源",
      tone: "priority",
      title: "用户优先来源",
    });
  });

  it("prioritizes awaiting_public_list and upcoming submissions ahead of concluded editions", () => {
    seedTestWorkspace(repo);
    repo.db
      .insert(venueReleaseWatches)
      .values({
        id: "iclr-2027",
        watch: {
          status: "awaiting_public_list",
          lastCheckedAt: "2026-12-21T10:00:00.000Z",
          lastSyncedAt: null,
          acceptedTotal: 0,
          matchedCount: 0,
          importedCount: 0,
          sourceUsed: "papercopilot",
          note: "放榜日已过，PaperCopilot 公开录用名单尚未更新（当前快照 42,762 篇投稿，Active 等状态不计为录用，抽样未见录用标记），系统将每日自动复查 · openreview_challenge_fallback_papercopilot",
          enabled: true,
        },
        override: true,
      })
      .run();

    const { items } = DeadlineListSchema.parse(
      listDeadlines(repo, { scope: "all" }, NOW),
    );
    const sorted = sortDeadlines(items, NOW);

    expect(sorted[0].id).toBe("iclr-2027");

    const iclrStatus = formatReleaseWatchStatus(sorted[0], NOW);
    expect(iclrStatus.label).toBe("等待公开录用名单");
    expect(iclrStatus.tone).toBe("awaiting");
    expect(iclrStatus.note).toContain("42,762");
    expect(iclrStatus.note).not.toContain(
      "openreview_challenge_fallback_papercopilot",
    );
    expect(iclrStatus.note).toContain("OpenReview 限流已自动回退公开镜像复核");

    const iclrCountdown = formatCountdownBadge(sorted[0], NOW);
    expect(iclrCountdown.text).toBe("放榜已过 4 天");
    expect(iclrCountdown.tone).toBe("awaiting");

    // Upcoming submission (ICML 2027) ranks ahead of concluded 2026 conference (ICML 2026).
    const icml2027Idx = sorted.findIndex((i) => i.id === "icml-2027");
    const icml2026Idx = sorted.findIndex((i) => i.id === "icml-2026");
    expect(icml2027Idx).toBeGreaterThan(-1);
    expect(icml2026Idx).toBeGreaterThan(icml2027Idx);

    // Filter by awaiting_public_list returns ICLR 2027
    const awaitingOnly = filterDeadlines(
      sorted,
      {
        scope: "tracked",
        stage: "awaiting_public_list",
        rank: "all",
        category: "all",
        query: "",
      },
      NOW,
    );
    expect(awaitingOnly.map((i) => i.id)).toEqual(["iclr-2027"]);

    // Only explicit priorities qualify.
    const priorityOnly = filterDeadlines(
      [...sorted,{...sorted[0],domainCore:true}],
      {
        scope: "all",
        stage: "all",
        rank: "priority",
        category: "all",
        query: "",
      },
      NOW,
    );
    expect(priorityOnly.length).toBeGreaterThan(0);
    expect(priorityOnly.every((i) => i.domainCore)).toBe(true);

    // Summary stats stay consistent across tracked vs all scopes
    const summaryAll = summarizeDeadlines(items, "all", NOW);
    expect(summaryAll.total).toBe(items.length);
    expect(summaryAll.awaitingPublicList).toBe(1);
    expect(summaryAll.upcomingSubmissions).toBeGreaterThan(0);
  });

  it("formats synced watch status with triage deep-link and handles civil vs UTC dates", () => {
    seedTestWorkspace(repo);
    const { items } = DeadlineListSchema.parse(
      listDeadlines(repo, { id: "iclr-2027" }, NOW),
    );
    const syncedItem = {
      ...items[0],
      releaseWatch: {
        ...items[0].releaseWatch,
        status: "synced" as const,
        acceptedTotal: 5120,
        matchedCount: 4,
        importedCount: 3,
      },
    };
    const syncedStatus = formatReleaseWatchStatus(syncedItem, NOW);
    expect(syncedStatus.label).toBe("已严筛同步 3 篇进待审阅");
    expect(syncedStatus.tone).toBe("synced");
    expect(syncedStatus.linkToTriage).toBe(true);
    expect(syncedStatus.note).toContain("5,120");

    expect(formatBeijingDate("2026-12-17T11:59:59.000Z", "notification")).toBe(
      "2026-12-17",
    );
    expect(formatBeijingDate("2027-04-26T00:00:00.000Z", "conference")).toBe(
      "2027-04-26",
    );
  });

  it("parses real GET /api/radar?arrivalTag=1 output with shared TaggedRadarListSchema", async () => {
    vi.setSystemTime(NOW);
    const tagged = repo.db
      .insert(radarItems)
      .values({
        uniqueKey: "doi:10.1000/iclr-2027-1",
        title: "Adaptive Information Retrieval with Latent Reasoning",
        authors: ["Alice Zhang"],
        authorProfiles: [],
        abstract: "A study on adaptive information retrieval.",
        doi: "10.1000/iclr-2027-1",
        externalUrl: "https://openreview.net/forum?id=abc",
        venueFullName: "International Conference on Learning Representations",
        venueTier: "CCF-A",
        publishedAt: "2027-04-26",
        fetchedAt: "2026-12-21T08:00:00.000Z",
        aiScore: 88,
        aiTldr: "面向查询诊断的潜在推理框架。",
        aiTransferNote: "可迁移到图分析任务。",
        matchedDirectionIds: [],
      })
      .returning({ id: radarItems.id })
      .get();
    repo.db.run(
      sql`UPDATE radar_items SET arrival_tag=${"新放榜 · ICLR 2027"} WHERE id=${tagged.id}`,
    );
    repo.db
      .insert(radarEntries)
      .values({
        radarItemId: tagged.id,
        day: "2026-12-22",
        stream: "latest",
        publicationDate: "2027-04-26",
        score: 88,
        directionIds: [],
        recommendReason: "新放榜 · ICLR 2027",
      })
      .run();

    const untagged = repo.db
      .insert(radarItems)
      .values({
        uniqueKey: "doi:10.1000/iclr-2027-2",
        title: "General Representation Learning",
        authors: ["Bob Li"],
        authorProfiles: [],
        abstract: "General ML study.",
        externalUrl: "https://openreview.net/forum?id=def",
        publishedAt: "2026-12-20",
        fetchedAt: "2026-12-21T08:00:00.000Z",
        aiScore: 82,
        aiTldr: null,
        aiTransferNote: null,
        matchedDirectionIds: [],
      })
      .returning({ id: radarItems.id })
      .get();
    repo.db
      .insert(radarEntries)
      .values({
        radarItemId: untagged.id,
        day: "2026-12-22",
        stream: "latest",
        publicationDate: "2026-12-20",
        score: 82,
        directionIds: [],
        recommendReason: "常规推荐",
      })
      .run();

    const response = await getRadarRoute(
      new Request(
        "http://localhost/api/radar?stream=latest&status=new&arrivalTag=1",
      ),
    );
    expect(response.status).toBe(200);
    const parsed = TaggedRadarListSchema.parse(await response.json());
    expect(parsed).toHaveLength(2);
    expect(parsed.find((row) => row.id === tagged.id)?.arrivalTag).toBe(
      "新放榜 · ICLR 2027",
    );
    expect(
      parsed.find((row) => row.id === untagged.id)?.arrivalTag,
    ).toBeUndefined();
  });

  it("defaults /venues tab to coverage for legacy E2E compatibility and honors ?tab=deadlines", () => {
    expect(resolveVenuesTab(null)).toBe("coverage");
    expect(resolveVenuesTab("coverage")).toBe("coverage");
    expect(resolveVenuesTab("deadlines")).toBe("deadlines");
    expect(resolveVenuesTab("unknown")).toBe("coverage");
  });
});
