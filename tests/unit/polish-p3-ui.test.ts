import { describe, expect, it } from "vitest";
import {
  buildInsightsApiUrl,
  buildInsightsPageQuery,
  deriveYearAxis,
  parseInsightsSearchParams,
} from "@/components/scholars/academic-insights";
import {
  backfillHref,
  isHeatCellInteractive,
  resolveRecentYears,
} from "@/components/scholars/insights-tables";
import {
  computeEdgeBadgePosition,
  quadraticBezierPoint,
  type NodeLabelObstacle,
} from "@/components/scholars/scholar-graph";
import {
  computeFocusedScholarGraphLayout,
  truncateScholarLabel,
} from "@/components/scholars/scholar-graph-layout";
import { formatVenueTierLabel } from "@/components/triage/publication";
import { resolveScrollSpySection } from "@/components/settings/settings-scroll-spy";
import {
  extractRefreshScopes,
  getRouteStarters,
  isNearScrollBottom,
  matchesRefreshScope,
} from "@/components/steward/panel";
import {
  formatCoverageBadge,
  formatCoverageScopeLabel,
  resolveVenueBadges,
  summarizeVenueError,
} from "@/components/tracking";

describe("PR-P3 Academic Insights & Scholar Graph polish", () => {
  it("makes zero-value heat cells non-interactive and preserves direction in backfill links", () => {
    expect(isHeatCellInteractive(0)).toBe(false);
    expect(isHeatCellInteractive(-1)).toBe(false);
    expect(isHeatCellInteractive(1)).toBe(true);
    expect(isHeatCellInteractive(42)).toBe(true);

    expect(backfillHref("archive", 2026)).toBe("/backfill?year=2026&venue=archive");
    expect(backfillHref("archive", 2026, "kt")).toBe(
      "/backfill?year=2026&venue=archive&direction=kt",
    );
    expect(backfillHref("archive")).toBe("/backfill?venue=archive");
  });

  it("omits default query params and shares the SWR key across venues and default scholars view", () => {
    const venuesUrl = buildInsightsApiUrl({
      view: "venues",
      yearRange: "all",
      directionId: "",
      venueType: "all",
      scholarScope: "all",
      q: "",
    });
    const scholarsDefaultUrl = buildInsightsApiUrl({
      view: "scholars",
      yearRange: "all",
      directionId: "",
      venueType: "all",
      scholarScope: "all",
      q: "",
    });
    expect(venuesUrl).toBe("/api/insights");
    expect(scholarsDefaultUrl).toBe(venuesUrl);

    expect(
      buildInsightsApiUrl({
        view: "scholars",
        yearRange: "2025",
        directionId: "kt",
        venueType: "conference",
        scholarScope: "followed",
        q: "Baker",
      }),
    ).toBe(
      "/api/insights?yearRange=2025&directionId=kt&venueType=conference&scholarScope=followed&q=Baker",
    );

    expect(
      buildInsightsApiUrl({
        view: "graph",
        yearRange: "all",
        directionId: "",
        venueType: "all",
        scholarScope: "all",
        q: "",
      }),
    ).toBeNull();
  });

  it("round-trips insights URL search params and omits defaults", () => {
    expect(
      buildInsightsPageQuery({
        view: "venues",
        yearRange: "all",
        directionId: "",
        venueType: "all",
        scholarScope: "all",
        q: "",
      }),
    ).toBe("");

    const qs = buildInsightsPageQuery({
      view: "scholars",
      yearRange: "recent3",
      directionId: "feedback",
      venueType: "journal",
      scholarScope: "followed",
      q: "Monash",
    });
    expect(qs).toBe(
      "view=scholars&yearRange=recent3&directionId=feedback&venueType=journal&scholarScope=followed&q=Monash",
    );
    expect(parseInsightsSearchParams(`?${qs}`)).toEqual({
      view: "scholars",
      yearRange: "recent3",
      directionId: "feedback",
      venueType: "journal",
      scholarScope: "followed",
      q: "Monash",
    });
  });

  it("derives year options and recent years dynamically from API data without hardcoding 2026", () => {
    const axis = deriveYearAxis([2015, 2020, 2027], "all");
    expect(axis.allLabel).toBe("2000–2027");
    expect(axis.options[0]).toBe("2027");
    expect(axis.options.at(-1)).toBe("2000");
    expect(resolveRecentYears([2015, 2025, 2027])).toEqual([2025, 2026, 2027]);
  });

  it("offsets co-authorship edge weight bubbles along the Bezier curve when colliding with a scholar label box", () => {
    const p1 = { x: 100, y: 200 };
    const p2 = { x: 500, y: 200 };
    const control = { x: 300, y: 200 };
    const mid = quadraticBezierPoint(p1, control, p2, 0.5);
    expect(mid).toEqual({ x: 300, y: 200 });

    // Place a scholar label box near the midpoint so t=0.5 collides (<26px) while t=0.38 clears cleanly
    const blockingLabel: NodeLabelObstacle = {
      left: 280,
      right: 340,
      top: 192,
      bottom: 213,
      cx: 310,
      cy: 158,
      radius: 26,
    };

    const placed = computeEdgeBadgePosition(p1, control, p2, [blockingLabel]);
    expect(placed.t).toBe(0.38);

    // Distance from badge center to the blocking label box must be >= 26px
    const dx = Math.max(
      blockingLabel.left - placed.point.x,
      0,
      placed.point.x - blockingLabel.right,
    );
    const dy = Math.max(
      blockingLabel.top - placed.point.y,
      0,
      placed.point.y - blockingLabel.bottom,
    );
    expect(Math.hypot(dx, dy)).toBeGreaterThanOrEqual(26);

    // Wide label blocking t=0.5 and t=0.38 shifts to t=0.62 or further along the curve
    const wideBlockingLabel: NodeLabelObstacle = {
      left: 235,
      right: 315,
      top: 192,
      bottom: 213,
      cx: 275,
      cy: 158,
      radius: 26,
    };
    const placedRight = computeEdgeBadgePosition(p1, control, p2, [
      wideBlockingLabel,
    ]);
    expect(placedRight.t).toBe(0.62);

    // Without obstacles, it stays cleanly at t=0.5
    const unobstructed = computeEdgeBadgePosition(p1, control, p2, []);
    expect(unobstructed.t).toBe(0.5);
  });

  it("uses normal offsets and intrusion penalties so edge weight badges have 0.0px overlap with scholar names on tight edges", () => {
    // Reproduce RL—DG short curved edge where Dana Márquez's label sits directly across the curve
    const dgPos = { x: 702, y: 185 };
    const rlPos = { x: 580, y: 268 };
    const mx = (rlPos.x + dgPos.x) / 2;
    const my = (rlPos.y + dgPos.y) / 2;
    const dx = dgPos.x - rlPos.x;
    const dy = dgPos.y - rlPos.y;
    const norm = Math.hypot(dx, dy);
    const curveOffset = Math.min(20, norm * 0.08);
    const control = {
      x: mx - (dy / norm) * curveOffset,
      y: my + (dx / norm) * curveOffset,
    };

    const dgObstacle: NodeLabelObstacle = {
      left: 648.6,
      right: 754.8,
      top: 221.9,
      bottom: 239.5,
      cx: dgPos.x,
      cy: dgPos.y,
      radius: 28,
    };
    const rlObstacle: NodeLabelObstacle = {
      left: 530,
      right: 630,
      top: 302,
      bottom: 323,
      cx: rlPos.x,
      cy: rlPos.y,
      radius: 26,
    };

    const placed = computeEdgeBadgePosition(rlPos, control, dgPos, [
      dgObstacle,
      rlObstacle,
    ]);

    const badgeRect = {
      left: placed.point.x - 11,
      right: placed.point.x + 11,
      top: placed.point.y - 9,
      bottom: placed.point.y + 9,
    };
    for (const obs of [dgObstacle, rlObstacle]) {
      const overlapX = Math.max(
        0,
        Math.min(badgeRect.right, obs.right) -
          Math.max(badgeRect.left, obs.left),
      );
      const overlapY = Math.max(
        0,
        Math.min(badgeRect.bottom, obs.bottom) -
          Math.max(badgeRect.top, obs.top),
      );
      expect(overlapX * overlapY).toBe(0);
    }

    // Full multi-node co-authorship cluster: every edge badge has 0.0px overlap with every label pill
    const clusterNodes = [
      { id: "dg", openAlexId: "A1", displayName: "Dana Márquez", group: "primary", followedAt: "2026-01-01", citedByCount: 28000 },
      { id: "rl", openAlexId: "A2", displayName: "Robin Gray", group: "primary", followedAt: "2026-01-01", citedByCount: 15000 },
      { id: "rb", openAlexId: "A3", displayName: "Sam Rowan", group: "primary", followedAt: "2026-01-01", citedByCount: 32000 },
      { id: "gs", openAlexId: "A4", displayName: "Jordan Blake", group: "primary", followedAt: "2026-01-01", citedByCount: 40000 },
      { id: "sk", openAlexId: "A5", displayName: "Srecko Joksimovic", group: "primary", followedAt: null, citedByCount: 6000 },
      { id: "ql", openAlexId: "A6", displayName: "Qi Liu", group: "primary", followedAt: "2026-01-01", citedByCount: 22000 },
      { id: "ec", openAlexId: "A7", displayName: "Enhong Chen", group: "primary", followedAt: "2026-01-01", citedByCount: 25000 },
    ];
    const clusterEdges = [
      { source: "dg", target: "rl", weight: 4 },
      { source: "dg", target: "rb", weight: 4 },
      { source: "dg", target: "gs", weight: 12 },
      { source: "dg", target: "sk", weight: 18 },
      { source: "rl", target: "rb", weight: 2 },
      { source: "gs", target: "sk", weight: 7 },
      { source: "ql", target: "ec", weight: 39 },
    ];
    const layout = computeFocusedScholarGraphLayout(clusterNodes, clusterEdges);
    const deg = new Map<string, number>();
    for (const e of clusterEdges) {
      deg.set(e.source, (deg.get(e.source) ?? 0) + 1);
      deg.set(e.target, (deg.get(e.target) ?? 0) + 1);
    }
    const obstacles: NodeLabelObstacle[] = clusterNodes.map((n) => {
      const p = layout.positions[n.id]!;
      const radius = 24 + Math.min(6, (deg.get(n.id) ?? 0) * 1.8);
      const label = truncateScholarLabel(n.displayName, 22);
      const units = [...label].reduce(
        (sum, ch) => sum + (ch.charCodeAt(0) > 255 ? 12.5 : 7.1),
        0,
      );
      const pillW = Math.max(54, Math.ceil(units + 16));
      const pillY = radius + 8;
      return {
        left: p.x - pillW / 2,
        right: p.x + pillW / 2,
        top: p.y + pillY,
        bottom: p.y + pillY + 21,
        cx: p.x,
        cy: p.y,
        radius,
      };
    });

    const placedBadges: Array<{ x: number; y: number }> = [];
    for (const e of clusterEdges) {
      const p1 = layout.positions[e.source]!;
      const p2 = layout.positions[e.target]!;
      const emx = (p1.x + p2.x) / 2;
      const emy = (p1.y + p2.y) / 2;
      const edx = p2.x - p1.x;
      const edy = p2.y - p1.y;
      const enorm = Math.hypot(edx, edy) || 1;
      const coff = Math.min(20, enorm * 0.08);
      const ctrl = {
        x: emx - (edy / enorm) * coff,
        y: emy + (edx / enorm) * coff,
      };
      const pos = computeEdgeBadgePosition(
        p1,
        ctrl,
        p2,
        obstacles,
        placedBadges,
      );
      placedBadges.push(pos.point);
      const rect = {
        left: pos.point.x - 11,
        right: pos.point.x + 11,
        top: pos.point.y - 9,
        bottom: pos.point.y + 9,
      };
      for (const obs of obstacles) {
        const ox = Math.max(
          0,
          Math.min(rect.right, obs.right) - Math.max(rect.left, obs.left),
        );
        const oy = Math.max(
          0,
          Math.min(rect.bottom, obs.bottom) - Math.max(rect.top, obs.top),
        );
        expect(ox * oy).toBe(0);
      }
    }
  });

  it("strips duplicate venue abbreviation prefixes in insights and triage tier badges", () => {
    expect(formatVenueTierLabel("LANGX 领域顶会", "LANGX")).toBe("领域顶会");
    expect(formatVenueTierLabel("CLIM 领域顶会", "CLIM")).toBe("领域顶会");
    expect(formatVenueTierLabel("ARCH 领域顶会", "ARCH")).toBe("领域顶会");
    expect(formatVenueTierLabel("LIFEX 领域顶会", "LIFEX")).toBe("领域顶会");
    expect(formatVenueTierLabel("JDS 领域顶刊", "JDS")).toBe("领域顶刊");
    expect(formatVenueTierLabel("JDS 领域顶刊", "JDS · 2026")).toBe("领域顶刊");
    expect(formatVenueTierLabel("CCF-A", "AAAI")).toBe("CCF-A");
    expect(formatVenueTierLabel("JCR Q1", "BEX")).toBe("JCR Q1");
    expect(formatVenueTierLabel("arXiv", "arXiv")).toBeNull();
    expect(formatVenueTierLabel(null, "LANGX")).toBeNull();
  });
});

describe("PR-P3 Settings Scroll-Spy", () => {
  const sections = [
    { id: "appearance" as const, relativeTop: -900, relativeBottom: -600 },
    { id: "profile" as const, relativeTop: -560, relativeBottom: -120 },
    { id: "models" as const, relativeTop: -80, relativeBottom: 240 },
    { id: "publishers" as const, relativeTop: 280, relativeBottom: 560 },
    { id: "backup" as const, relativeTop: 600, relativeBottom: 1100 },
  ];

  it("highlights appearance at top, backup at bottom, and tracks active section mid-scroll", () => {
    expect(
      resolveScrollSpySection({
        sections,
        scrollTop: 0,
        scrollHeight: 2400,
        clientHeight: 800,
        anchorOffset: 81,
      }),
    ).toBe("appearance");

    expect(
      resolveScrollSpySection({
        sections,
        scrollTop: 1595,
        scrollHeight: 2400,
        clientHeight: 800,
        anchorOffset: 81,
      }),
    ).toBe("backup");

    expect(
      resolveScrollSpySection({
        sections,
        scrollTop: 950,
        scrollHeight: 2400,
        clientHeight: 800,
        anchorOffset: 81,
        intersectingIds: new Set(["models"]),
      }),
    ).toBe("models");
  });
});

describe("PR-P3 Venues copy & badge deduplication", () => {
  it("deduplicates venue abbreviation prefixes and redundant top-venue badges", () => {
    expect(
      resolveVenueBadges({
        abbr: "CLIM",
        kind: "conference",
        rankValue: "CLIM 领域顶会",
      }),
    ).toEqual({ kindId: "top_conference", kindLabel: "领域顶会", isTop: true, rankLabel: null });

    expect(
      resolveVenueBadges({
        abbr: "LANGX",
        kind: "conference",
        rankValue: "LANGX 领域顶会",
      }),
    ).toEqual({ kindId: "top_conference", kindLabel: "领域顶会", isTop: true, rankLabel: null });

    expect(
      resolveVenueBadges({
        abbr: "AAAI",
        kind: "conference",
        rankValue: "CCF-A",
      }),
    ).toEqual({ kindId: "top_conference", kindLabel: "顶会", isTop: true, rankLabel: "CCF-A" });

    expect(
      resolveVenueBadges({
        abbr: "BEX",
        kind: "journal",
        rankValue: "JCR Q1",
      }),
    ).toEqual({ kindId: "top_journal", kindLabel: "顶刊", isTop: true, rankLabel: "JCR Q1" });
  });

  it("labels coverage summary and badges with 2026 scan scope and truncates long errors cleanly", () => {
    expect(
      formatCoverageScopeLabel([
        { yearsCovered: "2026" },
        { yearsCovered: "2026" },
      ]),
    ).toBe("2026 本轮扫描");

    const badge = formatCoverageBadge({
      venueId: "clim",
      venueAbbr: "CLIM",
      venueName: "AI for Climate Simulation",
      tier: "领域顶会",
      enabled: true,
      status: "complete",
      yearsCovered: "2026",
      totalScanned: 300,
      matchedCount: 1,
      providerUsed: "crossref",
      lastScannedAt: "2026-12-20T00:00:00Z",
      lastError: null,
    });
    expect(badge.text).toBe("2026 本轮扫描 · 已扫 300 · 命中 1 · Crossref");
    expect(badge.tone).toBe("complete");

    const longErr = summarizeVenueError(
      "2026 无独立届次 · ACL 官方 2026 年会列表确认 NAACL 2026 未单独举办，详见 https://www.aclweb.org/adminwiki/images/example-very-long-url-2026.pdf 及补充说明文档内容",
    );
    expect(longErr).not.toBeNull();
    expect(longErr!.truncated).toBe(true);
    expect(longErr!.summary).not.toContain("https://");
    expect(longErr!.full).toContain("https://");
  });
});

describe("PR-P3 Steward starters, targeted refresh, and smart scroll", () => {
  it("removes misplaced theme-switch and hardcoded direction count starters, keeping all prompts concise", () => {
    const routes = [
      "/triage",
      "/backfill",
      "/pulse",
      "/library",
      "/venues",
      "/scholars",
      "/settings",
      "/reader/demo",
      "/other",
    ];
    for (const route of routes) {
      const starters = getRouteStarters(route);
      expect(starters.length).toBeGreaterThanOrEqual(2);
      for (const prompt of starters) {
        expect(prompt).not.toContain("浅色主题");
        expect(prompt).not.toContain("8 个研究方向");
        expect(prompt.length).toBeLessThanOrEqual(18);
      }
    }
  });

  it("extracts refresh scopes from both payload.resources and payload.scopes and matches SWR keys selectively", () => {
    expect(
      extractRefreshScopes({ resources: ["venues", "radar"] }, ["profile"]),
    ).toEqual(["venues", "radar"]);
    expect(
      extractRefreshScopes(
        { resources: ["scholars"], scopes: ["scholars", "insights"] },
        [],
      ),
    ).toEqual(["scholars", "insights"]);
    expect(extractRefreshScopes({}, ["papers"])).toEqual(["papers"]);

    expect(matchesRefreshScope("/api/venues", ["venues"])).toBe(true);
    expect(matchesRefreshScope("/api/venues/coverage", ["venues"])).toBe(true);
    expect(matchesRefreshScope("/api/profile", ["venues"])).toBe(false);
    expect(matchesRefreshScope("/api/insights?yearRange=2026", ["scholars"])).toBe(
      true,
    );
    expect(matchesRefreshScope("/api/radar?stream=latest", [])).toBe(true);
    for (const scopes of [
      ["papers"],
      ["library"],
      ["matrix"],
      ["directions"],
      [],
    ]) {
      expect(matchesRefreshScope("/api/library-views#current", scopes)).toBe(
        true,
      );
      expect(
        matchesRefreshScope(
          ["/api/library-views/test/preview", "current", {}],
          scopes,
        ),
      ).toBe(true);
      expect(matchesRefreshScope("/api/library-views-extra", scopes)).toBe(
        false,
      );
    }
    expect(matchesRefreshScope("/api/library-views#current", ["news"])).toBe(
      false,
    );
    expect(matchesRefreshScope([{}, "/api/library-views"], ["library"])).toBe(
      false,
    );
    expect(matchesRefreshScope("/api/steward/chat", [])).toBe(false);
  });

  it("auto-scrolls only when the user is near the bottom of the stream", () => {
    expect(
      isNearScrollBottom({ scrollTop: 952, scrollHeight: 1400, clientHeight: 400 }),
    ).toBe(true);
    expect(
      isNearScrollBottom({ scrollTop: 990, scrollHeight: 1400, clientHeight: 400 }),
    ).toBe(true);
    expect(
      isNearScrollBottom({ scrollTop: 600, scrollHeight: 1400, clientHeight: 400 }),
    ).toBe(false);
  });
});
