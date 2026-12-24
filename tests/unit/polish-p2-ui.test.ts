import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { extractOutlineFromPageTexts } from "@/components/reader/pdf-content";
import {
  READER_READ_STATUS_OPTIONS,
  resolveReaderBackTarget,
} from "@/components/reader/reader-utils";
import { readStatuses } from "@/components/library/library-management";
import { resolveLibraryCardExcerpt } from "@/components/library/library-view";
import { parseBackfillTimelinePayload } from "@/components/backfill/evolution-timeline-layout";
import { timelineItemSchema } from "@/components/backfill/evolution-timeline";
import { getBackfillTimelineOverview } from "@/server/analytics/backfill-timeline";
import { openRepository } from "@/server/db";
import { radarEntries, radarItems, scholars, venues } from "@/server/db/schema";
import { backfillTimelineOverview } from "@/shared/backfill-timeline";

describe("PR-P2 UI Core Polish Unit Guards", () => {
  describe("Library card excerpt boilerplate filtering (#8a)", () => {
    it("filters degenerate AI template copy and falls back to real abstract", () => {
      const segments = resolveLibraryCardExcerpt({
        abstract:
          "We compare file indexing methods across 12,400 sample records.",
        metadata: {
          aiTldr:
            '做法：围绕“file indexing”给出方法设计与评估流程\n发现：题摘报告了与“file indexing”相关的模型或实验证据',
          aiTransferNote: "关注学者近期公开研究论文",
        },
      });
      expect(segments).toHaveLength(1);
      expect(segments[0]?.body).toContain("file indexing");
      expect(segments[0]?.body).not.toContain("给出方法设计与评估流程");
      expect(segments[0]?.body).not.toContain("题摘报告了");
    });

    it("preserves genuine non-degenerate AI TLDR segments", () => {
      const segments = resolveLibraryCardExcerpt({
        abstract: "English abstract fallback text.",
        metadata: {
          aiTldr:
            "做法：提出双通道动态信息检索架构，显式分离召回增益与排序增益。\n发现：在 3 个公开基准上 AUC 提升 2.4%。",
        },
      });
      expect(segments).toHaveLength(2);
      expect(segments[0]).toMatchObject({
        label: "做法",
        body: expect.stringContaining("双通道动态信息检索架构"),
      });
      expect(segments[1]).toMatchObject({
        label: "发现",
        body: expect.stringContaining("AUC 提升 2.4%"),
      });
    });

    it("falls back to non-degenerate transfer note when TLDR is boilerplate", () => {
      const segments = resolveLibraryCardExcerpt({
        abstract: "Fallback English abstract.",
        metadata: {
          aiTldr: "论文关注“Information Retrieval”相关新进展",
          aiTransferNote:
            "可直接复用其反事实去偏模块，用于模型泛化评测设计。",
        },
      });
      expect(segments).toHaveLength(1);
      expect(segments[0]?.body).toContain("反事实去偏模块");
    });
  });

  describe("Reader outline text-layer extraction (#1 + eng §4)", () => {
    it("extracts strictly nested L1/L2/L3 section hierarchy and ignores noise lines", () => {
      const outline = extractOutlineFromPageTexts([
        {
          page: 1,
          text: [
            "1",
            "Abstract",
            "This paper studies graph analysis under noisy responses.",
            "1 Introduction",
            "Figure 1: Overview of the architecture.",
            "2 Background and Related Work",
            "2.1 Graph Analysis Models",
          ].join("\n"),
        },
        {
          page: 3,
          text: [
            "3 Proposed Method",
            "3.1 Model Architecture",
            "3.1.1 Disentangled Representation Layer",
            "Table 1: Dataset statistics across schools.",
            "4 Experimental Setup",
            "4.1 Data Used",
            "References",
          ].join("\n"),
        },
      ]);

      const topTitles = outline.map((item) => item.title);
      expect(topTitles).toEqual([
        "Abstract",
        "1 Introduction",
        "2 Background and Related Work",
        "3 Proposed Method",
        "4 Experimental Setup",
        "References",
      ]);

      const method = outline.find((i) => i.title === "3 Proposed Method");
      expect(method?.page).toBe(3);
      expect(method?.children).toHaveLength(1);
      expect(method?.children[0]?.title).toBe("3.1 Model Architecture");
      expect(method?.children[0]?.children).toHaveLength(1);
      expect(method?.children[0]?.children[0]?.title).toBe(
        "3.1.1 Disentangled Representation Layer",
      );
    });
  });

  describe("Cross-page read status terminology parity (#8)", () => {
    it("matches /library readStatuses 100% identically in /reader", () => {
      expect(READER_READ_STATUS_OPTIONS).toEqual(
        readStatuses.map(([v, label]) => [v, label]),
      );
      expect(READER_READ_STATUS_OPTIONS.map(([, label]) => label)).toEqual([
        "未读",
        "精读中",
        "已读",
        "归档",
      ]);
    });
  });

  describe("Validated Reader return link (#4)", () => {
    it("preserves validated /triage and /backfill return paths with query params", () => {
      expect(resolveReaderBackTarget("/triage?status=new&view=list")).toEqual({
        href: "/triage?status=new&view=list",
        label: "待审阅",
        title: "返回待审阅",
      });
      expect(resolveReaderBackTarget("/backfill?year=2025")).toEqual({
        href: "/backfill?year=2025",
        label: "历史补档",
        title: "返回历史补档",
      });
    });

    it("falls back to same-origin referrer when ?from is absent", () => {
      expect(
        resolveReaderBackTarget(
          null,
          "http://127.0.0.1:13210/backfill?year=2024",
          "http://127.0.0.1:13210",
        ),
      ).toEqual({
        href: "/backfill?year=2024",
        label: "历史补档",
        title: "返回历史补档",
      });
    });

    it("rejects external, protocol-relative, or unknown paths and defaults to /library", () => {
      for (const unsafe of [
        "https://evil.example/triage",
        "//evil.example/triage",
        "javascript:alert(1)",
        "/api/papers",
        "/settings",
        "",
      ]) {
        expect(resolveReaderBackTarget(unsafe)).toEqual({
          href: "/library",
          label: "我的文献",
          title: "返回我的文献",
        });
      }
    });
  });

  describe("Evolution timeline overview & legacy compatibility parser (eng §2)", () => {
    const parseItem = (raw: unknown) => raw as { id: string };

    it("parses legacy bare array and { items } responses seamlessly", () => {
      const fromArray = parseBackfillTimelinePayload([{ id: "p1" }], parseItem);
      expect(fromArray).toEqual({
        mode: "legacy",
        items: [{ id: "p1" }],
        totalItems: null,
        directionCounts: null,
        columnStats: null,
      });

      const fromEnvelope = parseBackfillTimelinePayload(
        { items: [{ id: "p2" }] },
        parseItem,
      );
      expect(fromEnvelope).toEqual({
        mode: "legacy",
        items: [{ id: "p2" }],
        totalItems: null,
        directionCounts: null,
        columnStats: null,
      });
    });

    it("parses direct and nested mode=overview payloads with exact counts and columnStats", () => {
      const direct = parseBackfillTimelinePayload(
        {
          mode: "overview",
          totalItems: 9802,
          items: [{ id: "p-top" }],
          directionCounts: { "d-kt": 4200, "d-cd": 3100 },
          columnStats: [{ key: 2015, total: 266, shown: 48, overflow: 218 }],
        },
        parseItem,
      );
      expect(direct.mode).toBe("overview");
      expect(direct.totalItems).toBe(9802);
      expect(direct.items).toEqual([{ id: "p-top" }]);
      expect(direct.directionCounts).toEqual({ "d-kt": 4200, "d-cd": 3100 });
      expect(direct.columnStats).toEqual([
        { key: 2015, total: 266, shown: 48, overflow: 218 },
      ]);

      const nested = parseBackfillTimelinePayload(
        {
          overview: {
            total: 1200,
            nodes: [{ id: "p-nested" }],
            directionCounts: { "d-kt": 500 },
            columnStats: [{ year: 2024, total: 310 }],
          },
        },
        parseItem,
      );
      expect(nested.mode).toBe("overview");
      expect(nested.totalItems).toBe(1200);
      expect(nested.items).toEqual([{ id: "p-nested" }]);
      expect(nested.columnStats).toEqual([
        { key: 2024, total: 310, shown: undefined, overflow: undefined },
      ]);
    });

    it("unwraps real server getBackfillTimelineOverview output with 0 Zod errors and restores 340/full nodes and columnStats", () => {
      const repo = openRepository(":memory:");
      try {
        repo.db
          .insert(venues)
          .values({
            id: "v-aied",
            abbr: "AIED",
            fullName: "Artificial Intelligence in Education",
            kind: "conference",
            rankSystem: "other",
            rankValue: "AIED 领域顶会",
            connectorType: "dblp",
            connectorConfig: {},
          })
          .run();
        repo.db
          .insert(scholars)
          .values({
            openAlexId: "A5100453156",
            displayName: "Qi Liu",
            followedAt: "2026-12-21T00:00:00Z",
          })
          .run();

        // 1) Small dataset (< 340): verifies full node count restoration
        const smallSeed = Array.from({ length: 18 }, (_, idx) => ({
          id: `small-${String(idx).padStart(3, "0")}`,
          title: `Information Retrieval Study ${idx}`,
          authors: [idx === 0 ? "Qi Liu" : "Research Author"],
          externalUrl: `https://example.org/small-${idx}`,
          venueId: "v-aied",
          venueTier: "AIED 领域顶会",
          uniqueKey: `title:small-${idx}`,
          publishedAt: String(2015 + (idx % 12)),
          citationCount: idx * 25,
          aiScore: 80,
          triageStatus: idx % 5 === 0 ? ("saved" as const) : ("new" as const),
        }));
        repo.db.insert(radarItems).values(smallSeed).run();
        repo.db
          .insert(radarEntries)
          .values(
            smallSeed.map((row, idx) => ({
              radarItemId: row.id,
              stream: "backfill" as const,
              day: "2026-12-21",
              publicationDate: row.publishedAt,
              score: 80,
              recommendReason: "contract-test",
              directionIds: idx % 2 === 0 ? ["dir-kt", "dir-cd"] : ["dir-kt"],
              scholarIds:
                idx === 0 ? ["https://openalex.org/A5100453156"] : [],
              classic: idx === 0,
            })),
          )
          .run();

        const smallOverview = backfillTimelineOverview.parse(
          getBackfillTimelineOverview(repo, {}),
        );
        const parsedSmall = parseBackfillTimelinePayload(
          smallOverview,
          (item) => timelineItemSchema.parse(item),
        );
        expect(parsedSmall.mode).toBe("overview");
        expect(parsedSmall.items).toHaveLength(18);
        expect(parsedSmall.nodes).toHaveLength(18);
        expect(parsedSmall.totalItems).toBe(18);
        expect(parsedSmall.directionCounts).toEqual({
          "dir-kt": 18,
          "dir-cd": 9,
        });
        expect(parsedSmall.columnStats).toEqual(
          smallOverview.columnStats.map(({ key, total, shown, overflow }) => ({
            key,
            total,
            shown,
            overflow,
          })),
        );

        // 2) Large dataset (> 340): verifies 340 representative cap & exact full columnStats
        const extraSeed = Array.from({ length: 402 }, (_, idx) => ({
          id: `large-${String(idx).padStart(4, "0")}`,
          title: `Adaptive Assessment Benchmark ${idx}`,
          authors: ["Benchmark Author"],
          externalUrl: `https://example.org/large-${idx}`,
          venueId: "v-aied",
          venueTier: "AIED 领域顶会",
          uniqueKey: `title:large-${idx}`,
          publishedAt: String(2015 + (idx % 12)),
          citationCount: idx % 120,
          aiScore: 76,
          triageStatus: "new" as const,
        }));
        repo.db.transaction((tx) => {
          for (let offset = 0; offset < extraSeed.length; offset += 100) {
            const batch = extraSeed.slice(offset, offset + 100);
            tx.insert(radarItems).values(batch).run();
            tx.insert(radarEntries)
              .values(
                batch.map((row, idx) => ({
                  radarItemId: row.id,
                  stream: "backfill" as const,
                  day: "2026-12-21",
                  publicationDate: row.publishedAt,
                  score: 76,
                  recommendReason: "contract-test",
                  directionIds: idx % 3 === 0 ? ["dir-kt", "dir-cd"] : ["dir-kt"],
                  scholarIds: [],
                  classic: false,
                })),
              )
              .run();
          }
        });

        const fullOverview = backfillTimelineOverview.parse(
          getBackfillTimelineOverview(repo, {}),
        );
        const parsedFull = parseBackfillTimelinePayload(fullOverview, (item) =>
          timelineItemSchema.parse(item),
        );
        expect(parsedFull.mode).toBe("overview");
        expect(parsedFull.items).toHaveLength(340);
        expect(parsedFull.nodes).toHaveLength(340);
        expect(parsedFull.totalItems).toBe(420);
        expect(parsedFull.axisMode).toEqual(fullOverview.axisMode);
        expect(
          parsedFull.columnStats?.reduce((sum, stat) => sum + stat.total, 0),
        ).toBe(420);
        expect(parsedFull.columnStats).toEqual(
          fullOverview.columnStats.map(({ key, total, shown, overflow }) => ({
            key,
            total,
            shown,
            overflow,
          })),
        );
        expect(parsedFull.directionCounts).toEqual(fullOverview.directionCounts);
        expect(
          parsedFull.nodes?.find((node) => node.item.id === "small-000"),
        ).toMatchObject({
          hasFollowedAuthor: true,
          item: { venueAbbr: "AIED", triageStatus: "saved" },
        });
      } finally {
        repo.close();
      }
    });
  });

  describe("Scrim backdrop-filter ordering guard (P1 #6)", () => {
    it("declares -webkit-backdrop-filter before backdrop-filter on all drawer and dialog scrims", () => {
      const files = [
        "src/components/library/related-drawer.module.css",
        "src/components/scholars/scholar-drawer.module.css",
        "src/components/scholars/insights.module.css",
        "src/app/globals.css",
      ];
      for (const rel of files) {
        const css = readFileSync(resolve(process.cwd(), rel), "utf8");
        const matches = [...css.matchAll(/backdrop-filter:\s*blur\(4px\);/g)];
        expect(matches.length).toBeGreaterThanOrEqual(2);
        // Every standard `backdrop-filter: blur(4px);` must be immediately preceded by `-webkit-backdrop-filter: blur(4px);`
        expect(css).not.toMatch(
          /(?<!-webkit-)backdrop-filter:\s*blur\(4px\);\s*-webkit-backdrop-filter:\s*blur\(4px\);/,
        );
      }
    });
  });
});
