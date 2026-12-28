"use client";
import { localizeStarterDirection } from "../onboarding/topic-direction";

import { minYear, maxYear } from "@/shared/backfill-range";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import useSWR, { useSWRConfig } from "swr";
import { z } from "zod";
import {
  Archive,
  ArrowUpRight,
  Bookmark,
  BookmarkCheck,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  LoaderCircle,
  X,
} from "lucide-react";
import {
  PAPER_COUNT_URL,
  authorProfile,
  harvestedScholar,
  id,
  radarItem,
  radarList,
  type Direction,
  type Venue,
} from "@/shared";
import {
  RADAR_BACKFILL_COUNT,
  RADAR_PAGE_SIZE,
} from "@/shared/radar-feed-contract";
import { formatVenueTierLabel } from "@/shared/venue-badge";
import { LazyScope } from "@/i18n/client/lazy-scope";
import { useLocale } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
import { documentLocale } from "@/i18n/core/locale";
import { formatHttpErrorMessage, libraryFetch, request } from "../api";
import { useScholarDrawer } from "../scholars/scholar-context";
import { cleanAcademicTitle } from "../triage/editorial-abstract";
import { formatVenueWithYear } from "../triage/publication";
import { Empty, LoadError, Loading, useToast } from "../ui/feedback";
import {
  buildEvolutionTimelineLayout,
  citationsToTimelineY,
  columnIndexToX,
  formatCompactCount,
  parseBackfillTimelinePayload,
  parseTimelineDate,
  resolveTimelineAxisMode,
  type ParsedTimelinePayload,
  TIMELINE_CITATION_TICKS,
  TIMELINE_PAD_BOTTOM,
  TIMELINE_PAD_LEFT,
  TIMELINE_PAD_RIGHT,
  TIMELINE_PAD_TOP,
  TIMELINE_PLOT_H,
  TIMELINE_PLOT_W,
  TIMELINE_SVG_H,
  TIMELINE_SVG_W,
} from "./evolution-timeline-layout";
import styles from "./evolution-timeline.module.css";

const triageResultSchema = z.object({
  item: radarItem,
  undoPaperId: id.optional(),
  addedScholars: z.array(harvestedScholar).optional(),
});

export const timelineItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  venueId: z.string().nullable().optional().default(null),
  venueAbbr: z.string().nullable().optional().default(null),
  rawVenue: z.string().nullable().optional().default(null),
  venueTier: z.string().nullable().optional().default(null),
  publishedAt: z.string().nullable().optional().default(null),
  publicationDate: z.string().nullable().optional().default(null),
  citationCount: z.number().nullable().optional().default(null),
  entryScore: z.number().nullable().optional().default(null),
  aiScore: z.number().nullable().optional().default(null),
  triageStatus: z.string().optional().default("new"),
  classic: z.boolean().optional().default(false),
  matchedDirectionIds: z.array(z.string()).optional().default([]),
  matchedScholarIds: z.array(z.string()).optional().default([]),
  authors: z.array(z.string()).optional().default([]),
  authorProfiles: z.array(authorProfile).optional().default([]),
  aiTldr: z.string().nullable().optional().default(null),
  abstract: z.string().nullable().optional().default(null),
  externalUrl: z.string().nullable().optional().default(null),
});

export type TimelineRadarItem = z.infer<typeof timelineItemSchema>;

export async function fetchBackfillTimelinePayload(
  timelineUrl: string,
  fallbackRadarUrl: string,
  signal?: AbortSignal,
): Promise<ParsedTimelinePayload<TimelineRadarItem>> {
  const response = signal
    ? await libraryFetch(timelineUrl, { signal })
    : await libraryFetch(timelineUrl);
  if (response.status === 404) {
    const fallbackItems = await request(
      fallbackRadarUrl,
      radarList,
      "GET",
      undefined,
      { signal },
    );
    return {
      mode: "legacy",
      items: fallbackItems.map((item) => timelineItemSchema.parse(item)),
      totalItems: null,
      directionCounts: null,
      columnStats: null,
    };
  }
  const raw = await response.text();
  let parsedJson: unknown;
  let hasJson = false;
  if (raw.trim()) {
    try {
      parsedJson = JSON.parse(raw) as unknown;
      hasJson = true;
    } catch {
      hasJson = false;
    }
  }
  if (!response.ok) {
    throw new Error(
      formatHttpErrorMessage(response.status, hasJson ? parsedJson : undefined),
    );
  }
  if (!hasJson) {
    const en = documentLocale() === "en-US";
    throw new Error(
      en
        ? `Invalid server response (HTTP ${response.status}). Please try again.`
        : `服务端返回了无效响应（HTTP ${response.status}），请稍后重试`,
    );
  }
  return parseBackfillTimelinePayload(parsedJson, (item) =>
    timelineItemSchema.parse(item),
  );
}

export async function fetchBackfillTimelineItems(
  timelineUrl: string,
  fallbackRadarUrl: string,
): Promise<TimelineRadarItem[]> {
  const payload = await fetchBackfillTimelinePayload(
    timelineUrl,
    fallbackRadarUrl,
  );
  return payload.items;
}

function formatCitations(count: number | null | undefined): string {
  if (count === null || count === undefined) return "0";
  if (count >= 1000) return `${(count / 1000).toFixed(1)}k`;
  return String(count);
}

const MONTH_SHORT_EN = [
  "",
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function firstAuthorSummary(
  item: TimelineRadarItem,
  unknownFallback: string,
): string {
  const firstProfile =
    item.authorProfiles?.find((a) => a.position === "first") ??
    item.authorProfiles?.[0];
  if (firstProfile) {
    return firstProfile.affiliation
      ? `${firstProfile.name} · ${firstProfile.affiliation}`
      : firstProfile.name;
  }
  return item.authors[0] ?? unknownFallback;
}

export type EvolutionTimelineProps = {
  directions: Direction[];
  venues: Venue[];
  yearFilter?: string;
  yearRange?: [number, number];
  externalDirection: string;
  externalVenue: string;
  onTriggerBackfill: () => void;
  onSelectYear?: (year: number) => void;
  isSyncingBackfill: boolean;
};

export function EvolutionTimeline(props: EvolutionTimelineProps) {
  return (
    <LazyScope ns="backfill" fallback={<Loading />}>
      <EvolutionTimelineBody {...props} />
    </LazyScope>
  );
}

function EvolutionTimelineBody({
  directions,
  venues,
  yearFilter,
  yearRange,
  externalDirection,
  externalVenue,
  onTriggerBackfill,
  onSelectYear,
  isSyncingBackfill,
}: EvolutionTimelineProps) {
  const t = useT("backfill");
  const { locale } = useLocale();
  const toast = useToast();
  const { mutate: globalMutate } = useSWRConfig();
  const { isFollowedAuthor } = useScholarDrawer();

  const [legendDirectionId, setLegendDirectionId] = useState<string>("");
  const [serverOverviewActive, setServerOverviewActive] = useState(false);
  const [unfilteredOverviewTotal, setUnfilteredOverviewTotal] = useState<{
    scopeKey: string;
    total: number;
  } | null>(null);

  const baseScopeKey = `${yearFilter ?? ""}|${yearRange ? `${yearRange[0]}-${yearRange[1]}` : ""}|${externalVenue}`;
  const effectiveDirection =
    externalDirection || (serverOverviewActive ? legendDirectionId : "");

  const { timelineUrl, fallbackRadarUrl } = useMemo(() => {
    const timelineParams = new URLSearchParams({ mode: "overview" });
    const radarParams = new URLSearchParams({
      stream: "backfill",
      limit: String(RADAR_PAGE_SIZE),
    });
    if (yearFilter && yearFilter !== "all") {
      timelineParams.set("year", yearFilter);
      radarParams.set("year", yearFilter);
    }
    if (yearRange) {
      timelineParams.set("yearFrom", String(yearRange[0]));
      timelineParams.set("yearTo", String(yearRange[1]));
    }
    if (effectiveDirection) {
      timelineParams.set("directionId", effectiveDirection);
      radarParams.set("directionId", effectiveDirection);
    }
    if (externalVenue) {
      timelineParams.set("venueId", externalVenue);
      radarParams.set("venueId", externalVenue);
    }
    const qs = timelineParams.toString();
    return {
      timelineUrl: qs
        ? `/api/backfill/timeline?${qs}`
        : "/api/backfill/timeline",
      fallbackRadarUrl: `/api/radar?${radarParams.toString()}`,
    };
  }, [yearFilter, yearRange, effectiveDirection, externalVenue]);

  const timelineAbortRef = useRef<AbortController | null>(null);
  useEffect(() => () => timelineAbortRef.current?.abort(), []);

  const radarRes = useSWR(
    timelineUrl,
    async (url) => {
      timelineAbortRef.current?.abort();
      const controller = new AbortController();
      timelineAbortRef.current = controller;
      const payload = await fetchBackfillTimelinePayload(
        url,
        fallbackRadarUrl,
        controller.signal,
      );
      if (controller.signal.aborted) return payload;
      if (payload.mode === "overview") {
        setServerOverviewActive(true);
        if (!effectiveDirection && payload.totalItems !== null) {
          setUnfilteredOverviewTotal({
            scopeKey: baseScopeKey,
            total: payload.totalItems,
          });
        }
      }
      return payload;
    },
    { keepPreviousData: true, shouldRetryOnError: false },
  );

  const [hoveredDirectionId, setHoveredDirectionId] = useState<string | null>(
    null,
  );
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [abstractExpanded, setAbstractExpanded] = useState(false);
  const [savingId, setSavingId] = useState<string | null>(null);

  const venueMap = useMemo(
    () => new Map(venues.map((v) => [v.id, v])),
    [venues],
  );

  const axisMode = useMemo(
    () => resolveTimelineAxisMode(yearFilter, yearRange),
    [yearFilter, yearRange],
  );

  const payload = radarRes.data;
  const baseFilteredItems = useMemo(() => {
    const raw = payload?.items ?? [];
    return raw.filter((item) => {
      if (externalVenue && item.venueId !== externalVenue) return false;
      if (yearRange) {
        const y = parseTimelineDate(item).year;
        if (y < yearRange[0] || y > yearRange[1]) return false;
      }
      return true;
    });
  }, [payload?.items, externalVenue, yearRange]);

  const directionCounts = useMemo(() => {
    if (payload?.mode === "overview" && payload.directionCounts) {
      return new Map(Object.entries(payload.directionCounts));
    }
    const counts = new Map<string, number>();
    for (const item of baseFilteredItems) {
      for (const dirId of new Set(item.matchedDirectionIds)) {
        counts.set(dirId, (counts.get(dirId) ?? 0) + 1);
      }
    }
    return counts;
  }, [payload, baseFilteredItems]);

  const activeLegendDirection = externalDirection || legendDirectionId;
  const focusDirectionId = hoveredDirectionId || activeLegendDirection || null;

  const visibleItems = useMemo(() => {
    if (!activeLegendDirection) return baseFilteredItems;
    return baseFilteredItems.filter((item) =>
      item.matchedDirectionIds.includes(activeLegendDirection),
    );
  }, [baseFilteredItems, activeLegendDirection]);

  const serverPlottedNodes = useMemo(() => {
    if (
      payload?.mode !== "overview" ||
      !payload.nodes ||
      (payload.axisMode && payload.axisMode.kind !== axisMode.kind) ||
      (payload.axisMode?.kind === "multi_year" &&
        axisMode.kind === "multi_year" &&
        (payload.axisMode.years.length !== axisMode.years.length ||
          payload.axisMode.years[0] !== axisMode.years[0]))
    ) {
      return null;
    }
    return payload.nodes
      .filter(({ item }) => {
        if (externalVenue && item.venueId !== externalVenue) return false;
        if (yearRange) {
          const y = parseTimelineDate(item).year;
          if (y < yearRange[0] || y > yearRange[1]) return false;
        }
        if (
          activeLegendDirection &&
          !item.matchedDirectionIds.includes(activeLegendDirection)
        ) {
          return false;
        }
        return true;
      })
      .map((node) => ({
        item: node.item,
        x: node.x,
        y: node.y,
        r: node.r,
        directionIds: node.item.matchedDirectionIds,
        primaryDirectionId: node.item.matchedDirectionIds[0] ?? null,
        year: node.year,
        month: node.month,
        citations: node.item.citationCount ?? 0,
        priority: node.priority,
        hasFollowedAuthor:
          node.hasFollowedAuthor ||
          node.item.authors.some((authorName) =>
            isFollowedAuthor(authorName, node.item.matchedScholarIds),
          ),
        isSaved: node.item.triageStatus === "saved",
      }));
  }, [
    payload,
    axisMode,
    externalVenue,
    yearRange,
    activeLegendDirection,
    isFollowedAuthor,
  ]);

  const clientLayout = useMemo(() => {
    if (serverPlottedNodes) return null;
    return buildEvolutionTimelineLayout({
      items: visibleItems,
      axisMode,
      isFollowed: (item) =>
        item.authors.some((authorName) =>
          isFollowedAuthor(authorName, item.matchedScholarIds),
        ),
    });
  }, [serverPlottedNodes, visibleItems, axisMode, isFollowedAuthor]);

  const plottedNodes = serverPlottedNodes ?? clientLayout!.plottedNodes;
  const keys =
    axisMode.kind === "single_year" ? axisMode.months : axisMode.years;
  const columnStep = clientLayout
    ? clientLayout.columnStep
    : keys.length > 1
      ? TIMELINE_PLOT_W / (keys.length - 1)
      : TIMELINE_PLOT_W;

  const columnStats = useMemo(() => {
    const formatAxisLabel = (key: number) =>
      axisMode.kind === "single_year"
        ? locale === "en-US"
          ? (MONTH_SHORT_EN[key] ?? `M${key}`)
          : `${key}月`
        : String(key);

    if (clientLayout && (payload?.mode !== "overview" || !payload.columnStats)) {
      return clientLayout.columnStats.map((stat) => ({
        ...stat,
        label: formatAxisLabel(stat.key),
      }));
    }
    const byKey = new Map((payload?.columnStats ?? []).map((s) => [s.key, s]));
    if (clientLayout) {
      return clientLayout.columnStats.map((stat) => {
        const serverStat = byKey.get(stat.key);
        const total = serverStat
          ? Math.max(stat.shown, serverStat.total)
          : stat.total;
        return {
          ...stat,
          label: formatAxisLabel(stat.key),
          total,
          overflow:
            serverStat?.overflow ??
            (serverStat ? Math.max(0, total - stat.shown) : stat.overflow),
          compactCount: formatCompactCount(total),
        };
      });
    }
    const shownByKey = new Map<number, number>();
    for (const node of plottedNodes) {
      const key = axisMode.kind === "single_year" ? node.month : node.year;
      shownByKey.set(key, (shownByKey.get(key) ?? 0) + 1);
    }
    return keys.map((key, idx) => {
      const shown = shownByKey.get(key) ?? 0;
      const serverStat = byKey.get(key);
      const total = Math.max(shown, serverStat?.total ?? shown);
      return {
        key,
        label: formatAxisLabel(key),
        x: columnIndexToX(idx, keys.length),
        total,
        shown,
        overflow: serverStat?.overflow ?? Math.max(0, total - shown),
        compactCount: formatCompactCount(total),
      };
    });
  }, [clientLayout, payload, plottedNodes, axisMode.kind, keys, locale]);

  const totalBaseCount =
    payload?.mode === "overview"
      ? unfilteredOverviewTotal?.scopeKey === baseScopeKey
        ? unfilteredOverviewTotal.total
        : (payload.totalItems ?? baseFilteredItems.length)
      : baseFilteredItems.length;
  const totalVisibleCount =
    payload?.mode === "overview" && activeLegendDirection
      ? (directionCounts.get(activeLegendDirection) ??
        payload.totalItems ??
        visibleItems.length)
      : payload?.mode === "overview" && payload.totalItems !== null
        ? payload.totalItems
        : visibleItems.length;

  const maxBucketTotal = useMemo(
    () => Math.max(1, ...columnStats.map((s) => s.total)),
    [columnStats],
  );

  const hoveredNode = useMemo(
    () =>
      hoveredId
        ? (plottedNodes.find((n) => n.item.id === hoveredId) ?? null)
        : null,
    [hoveredId, plottedNodes],
  );

  const selectedNode = useMemo(
    () =>
      selectedId
        ? (plottedNodes.find((n) => n.item.id === selectedId) ?? null)
        : null,
    [selectedId, plottedNodes],
  );

  const milestoneColumn = useMemo(
    () =>
      axisMode.kind === "multi_year"
        ? (columnStats.find((s) => s.key === minYear) ?? null)
        : null,
    [axisMode.kind, columnStats],
  );

  async function handleSavePaper(item: TimelineRadarItem) {
    if (savingId || item.triageStatus === "saved") return;
    setSavingId(item.id);
    try {
      const updated = await request(
        `/api/radar/${item.id}/triage`,
        triageResultSchema,
        "POST",
        { action: "save" },
      );
      await radarRes.mutate(
        (current) =>
          current
            ? {
                ...current,
                items: current.items.map((r) =>
                  r.id === item.id ? { ...r, ...updated.item } : r,
                ),
                ...(current.nodes
                  ? {
                      nodes: current.nodes.map((node) =>
                        node.item.id === item.id
                          ? { ...node, item: { ...node.item, ...updated.item } }
                          : node,
                      ),
                    }
                  : {}),
              }
            : current,
        false,
      );
      await globalMutate(
        (k) =>
          typeof k === "string" &&
          (k === "/api/papers" ||
            k.startsWith("/api/papers?") ||
            k === PAPER_COUNT_URL ||
            k === RADAR_BACKFILL_COUNT ||
            k.startsWith("/api/radar?") ||
            k.startsWith("/api/backfill/timeline")),
      );
      const harvested = updated.addedScholars ?? [];
      if (harvested.length > 0) {
        window.dispatchEvent(new Event("folio:scholars-updated"));
      }
      toast(t("savedToLibraryToast"));
    } catch {
      toast(t("saveFailedToast"), true);
    } finally {
      setSavingId(null);
    }
  }

  function selectNode(nodeId: string) {
    setSelectedId(nodeId);
    setAbstractExpanded(false);
  }

  if (radarRes.error) {
    return <LoadError retry={() => void radarRes.mutate()} />;
  }

  if (!radarRes.data) {
    return <Loading />;
  }

  if (baseFilteredItems.length === 0) {
    return (
      <Empty
        icon={<Archive size={38} className="accent" />}
        title={t("timelineEmptyTitle")}
        description={t("timelineEmptyDesc")}
      >
        <button
          type="button"
          className="primary"
          disabled={isSyncingBackfill}
          onClick={onTriggerBackfill}
        >
          <Archive size={16} />
          {t("startDeepBackfillBtn", { min: String(minYear), max: String(maxYear()) })}
        </button>
      </Empty>
    );
  }

  const tooltipLeftPct = hoveredNode
    ? (hoveredNode.x / TIMELINE_SVG_W) * 100
    : 50;
  const tooltipTopPct = hoveredNode
    ? (hoveredNode.y / TIMELINE_SVG_H) * 100
    : 50;
  const flipTooltipLeft = tooltipLeftPct > 64;
  const flipTooltipBottom = tooltipTopPct > 62;

  const visibleDirections = directions.filter(
    (dir) =>
      (directionCounts.get(dir.id) ?? 0) > 0 || activeLegendDirection === dir.id,
  );

  return (
    <div
      className={styles.root}
      data-evolution-timeline="true"
      data-timeline-mode={axisMode.kind}
    >
      <div className={styles.inner}>
        <div
          className={styles.legendBar}
          role="group"
          aria-label={t("legendFilterAria")}
        >
          <div className={styles.directionPills}>
            <button
              type="button"
              className={styles.dirPill}
              aria-pressed={!activeLegendDirection}
              disabled={Boolean(externalDirection)}
              onMouseEnter={() => setHoveredDirectionId(null)}
              onClick={() => setLegendDirectionId("")}
            >
              <span>{t("allDirectionsPill")}</span>
              <span className={styles.dirCount}>{totalBaseCount}</span>
            </button>
            {visibleDirections.map((dir) => {
              const count = directionCounts.get(dir.id) ?? 0;
              const pressed = activeLegendDirection === dir.id;
              return (
                <button
                  key={dir.id}
                  type="button"
                  className={styles.dirPill}
                  aria-pressed={pressed}
                  disabled={
                    Boolean(externalDirection) && externalDirection !== dir.id
                  }
                  onMouseEnter={() => setHoveredDirectionId(dir.id)}
                  onMouseLeave={() =>
                    setHoveredDirectionId((curr) =>
                      curr === dir.id ? null : curr,
                    )
                  }
                  onClick={() =>
                    setLegendDirectionId((prev) =>
                      prev === dir.id ? "" : dir.id,
                    )
                  }
                >
                  <span>{localizeStarterDirection(dir, locale).name}</span>
                  <span className={styles.dirCount}>{count}</span>
                </button>
              );
            })}
          </div>

          <div className={styles.metaLegend}>
            <span className={styles.metaLegendItem}>
              <span className={styles.haloSwatch} aria-hidden="true" />
              {t("followedScholarsLegend")}
            </span>
            <span className={styles.metaLegendItem}>
              <span className={styles.savedSwatch} aria-hidden="true" />
              {t("savedLegend")}
            </span>
            <span>
              {axisMode.kind === "single_year"
                ? t("timelineSummarySingleYear", {
                    year: String(axisMode.year),
                    shown: plottedNodes.length,
                    total: totalVisibleCount,
                  })
                : plottedNodes.length < totalVisibleCount
                  ? t("timelineSummaryCurated", {
                      shown: plottedNodes.length,
                      total: totalVisibleCount,
                    })
                  : t("timelineSummaryAll", { count: plottedNodes.length })}
            </span>
          </div>
        </div>

        <div className={styles.stage}>
          <svg
            className={styles.svg}
            viewBox={`0 0 ${TIMELINE_SVG_W} ${TIMELINE_SVG_H}`}
            role="img"
            aria-label={
              axisMode.kind === "single_year"
                ? t("svgAriaSingleYear", { year: String(axisMode.year) })
                : t("svgAriaMultiYear", { min: String(minYear), max: String(maxYear()) })
            }
            data-timeline-svg="true"
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                setSelectedId(null);
              }
            }}
          >
            {milestoneColumn && (
              <g data-timeline-milestone-guide={minYear}>
                <rect
                  x={milestoneColumn.x - 18}
                  y={TIMELINE_PAD_TOP}
                  width={36}
                  height={TIMELINE_PLOT_H}
                  rx={8}
                  className={styles.milestoneBand}
                />
                <line
                  x1={milestoneColumn.x}
                  y1={47}
                  x2={milestoneColumn.x}
                  y2={TIMELINE_SVG_H - TIMELINE_PAD_BOTTOM}
                  className={styles.milestoneLine}
                />
              </g>
            )}

            {TIMELINE_CITATION_TICKS.map((tick) => {
              const y = citationsToTimelineY(tick);
              return (
                <g key={tick} data-timeline-ytick={tick}>
                  <line
                    x1={TIMELINE_PAD_LEFT}
                    y1={y}
                    x2={TIMELINE_SVG_W - TIMELINE_PAD_RIGHT}
                    y2={y}
                    className={
                      tick === 0 ? styles.gridLine : styles.gridLineDashed
                    }
                  />
                  <text
                    x={TIMELINE_PAD_LEFT - 10}
                    y={y + 4}
                    textAnchor="end"
                    className={styles.axisTick}
                  >
                    {tick === 1000 ? "1000+" : String(tick)}
                  </text>
                </g>
              );
            })}

            <text
              x={16}
              y={TIMELINE_PAD_TOP + TIMELINE_PLOT_H / 2}
              textAnchor="middle"
              transform={`rotate(-90 16 ${TIMELINE_PAD_TOP + TIMELINE_PLOT_H / 2})`}
              className={styles.axisTitle}
            >
              {t("yAxisTitle")}
            </text>

            {columnStats.map((stat, colIdx) => {
              const canFilterYear =
                axisMode.kind === "multi_year" &&
                Boolean(onSelectYear) &&
                stat.total > 0;
              const denseMultiYear =
                axisMode.kind === "multi_year" && columnStats.length > 16;
              const showBottomTick =
                !denseMultiYear ||
                colIdx === 0 ||
                colIdx === columnStats.length - 1 ||
                colIdx % 2 === 0;
              const barW = Math.min(44, columnStep * 0.54);
              const densityRatio =
                stat.total > 0
                  ? Math.log10(stat.total + 1) / Math.log10(maxBucketTotal + 1)
                  : 0;
              const barH =
                stat.total > 0
                  ? Math.max(20, densityRatio * TIMELINE_PLOT_H)
                  : 0;
              const barY = TIMELINE_SVG_H - TIMELINE_PAD_BOTTOM - barH;
              const tickAttr =
                axisMode.kind === "single_year"
                  ? `${axisMode.year}-${String(stat.key).padStart(2, "0")}`
                  : String(stat.key);

              return (
                <g key={`col-${stat.key}`} data-timeline-xtick={tickAttr}>
                  {!(axisMode.kind === "multi_year" && stat.key === minYear) && (
                    <line
                      x1={stat.x}
                      y1={TIMELINE_PAD_TOP}
                      x2={stat.x}
                      y2={TIMELINE_SVG_H - TIMELINE_PAD_BOTTOM}
                      className={styles.gridLine}
                    />
                  )}

                  {stat.total > 0 && (
                    <rect
                      x={stat.x - barW / 2}
                      y={barY}
                      width={barW}
                      height={barH}
                      rx={8}
                      className={
                        canFilterYear
                          ? styles.densityBarInteractive
                          : styles.densityBar
                      }
                      onClick={(e) => {
                        if (!canFilterYear) return;
                        e.stopPropagation();
                        onSelectYear?.(stat.key);
                      }}
                    />
                  )}

                  {stat.total > 0 && (
                    <text
                      x={stat.x}
                      y={18}
                      textAnchor="middle"
                      data-timeline-col-count={tickAttr}
                      className={
                        canFilterYear
                          ? styles.columnCountInteractive
                          : styles.columnCount
                      }
                      role={canFilterYear ? "button" : undefined}
                      tabIndex={canFilterYear ? 0 : undefined}
                      aria-label={
                        canFilterYear
                          ? t("colAriaYear", {
                              year: String(stat.key),
                              total: stat.total,
                            })
                          : t("colAriaMonth", {
                              label: stat.label,
                              total: stat.total,
                            })
                      }
                      onClick={(e) => {
                        if (!canFilterYear) return;
                        e.stopPropagation();
                        onSelectYear?.(stat.key);
                      }}
                      onKeyDown={(e) => {
                        if (
                          canFilterYear &&
                          (e.key === "Enter" || e.key === " ")
                        ) {
                          e.preventDefault();
                          onSelectYear?.(stat.key);
                        }
                      }}
                    >
                      {stat.overflow > 0
                        ? `+${stat.compactCount}`
                        : stat.compactCount}
                    </text>
                  )}

                  {showBottomTick && (
                    <text
                      x={stat.x}
                      y={TIMELINE_SVG_H - TIMELINE_PAD_BOTTOM + 22}
                      textAnchor="middle"
                      className={
                        canFilterYear
                          ? styles.axisTickInteractive
                          : axisMode.kind === "multi_year" &&
                              (stat.key === axisMode.years[0] ||
                                stat.key ===
                                  axisMode.years[axisMode.years.length - 1])
                            ? styles.axisTickStrong
                            : styles.axisTick
                      }
                      onClick={(e) => {
                        if (!canFilterYear) return;
                        e.stopPropagation();
                        onSelectYear?.(stat.key);
                      }}
                    >
                      {stat.label}
                    </text>
                  )}
                </g>
              );
            })}

            {plottedNodes.map((node) => {
              const isSelected = selectedId === node.item.id;
              const isHovered = hoveredId === node.item.id;
              const matchesFocusDir = focusDirectionId
                ? node.directionIds.includes(focusDirectionId)
                : false;
              const isHighlighted =
                isSelected ||
                isHovered ||
                matchesFocusDir ||
                (!focusDirectionId &&
                  (node.hasFollowedAuthor ||
                    node.isSaved ||
                    node.citations >= 100));
              const dimmed =
                (Boolean(hoveredId) && !isHovered && !isSelected) ||
                (Boolean(focusDirectionId) && !matchesFocusDir && !isSelected);

              return (
                <g
                  key={node.item.id}
                  className={styles.nodeGroup}
                  style={{ opacity: dimmed ? 0.22 : 1 }}
                  tabIndex={0}
                  role="button"
                  aria-label={t("nodeAria", {
                    title: node.item.title,
                    year: String(node.year),
                    citations: node.citations,
                  })}
                  data-timeline-node={node.item.id}
                  onMouseEnter={() => setHoveredId(node.item.id)}
                  onMouseLeave={() =>
                    setHoveredId((prev) =>
                      prev === node.item.id ? null : prev,
                    )
                  }
                  onFocus={() => setHoveredId(node.item.id)}
                  onBlur={() =>
                    setHoveredId((prev) =>
                      prev === node.item.id ? null : prev,
                    )
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    selectNode(node.item.id);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      selectNode(node.item.id);
                    }
                  }}
                >
                  {node.hasFollowedAuthor && (
                    <circle
                      cx={node.x}
                      cy={node.y}
                      r={node.r + 3.8}
                      className={styles.nodeHalo}
                    />
                  )}
                  {node.isSaved && (
                    <circle
                      cx={node.x}
                      cy={node.y}
                      r={node.r + 2.2}
                      className={styles.nodeSavedRing}
                    />
                  )}
                  {isSelected && (
                    <circle
                      cx={node.x}
                      cy={node.y}
                      r={node.r + 5}
                      className={styles.nodeSelectedRing}
                    />
                  )}
                  <circle
                    cx={node.x}
                    cy={node.y}
                    r={isHovered || isSelected ? node.r + 1.6 : node.r}
                    className={
                      isHighlighted
                        ? `${styles.nodeDot} ${styles.nodeDotAccent}`
                        : `${styles.nodeDot} ${styles.nodeDotNeutral}`
                    }
                    fillOpacity={
                      isHovered || isSelected
                        ? 0.96
                        : isHighlighted
                          ? 0.82
                          : 0.62
                    }
                  />
                </g>
              );
            })}

            {milestoneColumn && (
              <g data-timeline-milestone={minYear}>
                <rect
                  x={milestoneColumn.x - 18}
                  y={TIMELINE_PAD_TOP}
                  width={36}
                  height={TIMELINE_PLOT_H}
                  rx={8}
                  fill="none"
                  pointerEvents="none"
                />
                <g transform={`translate(${milestoneColumn.x - 4}, 27)`}>
                  <rect
                    x={0}
                    y={0}
                    width={92}
                    height={20}
                    rx={10}
                    className={styles.milestonePill}
                  />
                  <text
                    x={46}
                    y={13.5}
                    textAnchor="middle"
                    className={styles.milestoneLabel}
                  >
                    {t("milestoneStart", { year: String(minYear) })}
                  </text>
                </g>
              </g>
            )}
          </svg>

          {hoveredNode &&
            (() => {
              const hoveredVenue = venueMap.get(hoveredNode.item.venueId ?? "");
              const hoveredVenueBadge = formatVenueWithYear(
                hoveredNode.item.venueAbbr ??
                  hoveredVenue?.abbr ??
                  hoveredNode.item.rawVenue ??
                  t("trackedVenueFallback"),
                hoveredVenue?.kind,
                hoveredNode.year,
              );
              const hoveredTier = formatVenueTierLabel(
                hoveredNode.item.venueTier,
                hoveredVenueBadge.abbr,
              );
              return (
                <div
                  className={styles.tooltip}
                  data-timeline-tooltip="true"
                  style={{
                    left: `${Math.min(92, Math.max(8, tooltipLeftPct))}%`,
                    top: `${Math.min(88, Math.max(10, tooltipTopPct))}%`,
                    transform: `translate(${flipTooltipLeft ? "calc(-100% - 14px)" : "14px"}, ${flipTooltipBottom ? "calc(-100% - 12px)" : "-50%"})`,
                  }}
                >
                  <div className={styles.tooltipTitle}>
                    {cleanAcademicTitle(hoveredNode.item.title)}
                  </div>
                  <div className={styles.tooltipMeta}>
                    <span
                      className={styles.tooltipVenue}
                      data-venue-badge="true"
                      data-venue-kind={
                        hoveredVenueBadge.isConference
                          ? "conference"
                          : "journal"
                      }
                    >
                      {hoveredVenueBadge.label}
                    </span>
                    {hoveredTier && <span>{hoveredTier}</span>}
                    {!hoveredVenueBadge.yearIncluded && (
                      <span>{hoveredNode.year}</span>
                    )}
                    <span>
                      {t("citationsLabel", {
                        value: formatCitations(hoveredNode.citations),
                      })}
                    </span>
                  </div>
                  <div className={styles.tooltipAuthor}>
                    {firstAuthorSummary(hoveredNode.item, t("unknownAuthor"))}
                  </div>
                </div>
              );
            })()}

          <div className={styles.chartCaption}>
            {axisMode.kind === "single_year" ? (
              <span>{t("captionSingleYear", { year: String(axisMode.year) })}</span>
            ) : (
              <span>{t("captionMultiYear")}</span>
            )}
          </div>
        </div>

        {selectedNode &&
          (() => {
            const selectedVenue = venueMap.get(selectedNode.item.venueId ?? "");
            const selectedVenueBadge = formatVenueWithYear(
              selectedNode.item.venueAbbr ??
                selectedVenue?.abbr ??
                selectedNode.item.rawVenue ??
                t("trackedVenueFallback"),
              selectedVenue?.kind,
              selectedNode.year,
            );
            const selectedTier = formatVenueTierLabel(
              selectedNode.item.venueTier,
              selectedVenueBadge.abbr,
            );
            return (
              <section
                className={styles.previewCard}
                aria-label={t("previewCardAria")}
                data-timeline-preview="true"
              >
                <div className={styles.previewTop}>
                  <div className={styles.previewBadges}>
                    <span
                      className={styles.venueBadge}
                      data-venue-badge="true"
                      data-venue-kind={
                        selectedVenueBadge.isConference
                          ? "conference"
                          : "journal"
                      }
                    >
                      {selectedVenueBadge.label}
                    </span>
                    {selectedTier && (
                      <span className={styles.tierBadge}>{selectedTier}</span>
                    )}
                    {!selectedVenueBadge.yearIncluded && (
                      <span className={styles.metaPill}>
                        {selectedNode.year}
                      </span>
                    )}
                    <span className={styles.metaPill}>
                      {t("citationsLabel", {
                        value: formatCitations(selectedNode.citations),
                      })}
                    </span>
                    {selectedNode.hasFollowedAuthor && (
                      <span className={styles.followedBadge}>
                        {t("followedScholarPaper")}
                      </span>
                    )}
                    {selectedNode.isSaved && (
                      <span className={styles.savedBadge}>
                        <CheckCircle2 size={12} />
                        {t("savedBadge")}
                      </span>
                    )}
                  </div>

                  <button
                    type="button"
                    className="icon"
                    aria-label={t("closePreviewAria")}
                    onClick={() => setSelectedId(null)}
                  >
                    <X size={16} />
                  </button>
                </div>

                <h3 className={styles.previewTitle}>
                  {cleanAcademicTitle(selectedNode.item.title)}
                </h3>

                <div className={styles.previewAuthors}>
                  {selectedNode.item.authorProfiles.length > 0
                    ? selectedNode.item.authorProfiles
                        .slice(0, 5)
                        .map((ap, idx) => (
                          <span
                            key={`${ap.name}-${idx}`}
                            className={styles.previewAuthorItem}
                          >
                            <span className={styles.previewAuthorName}>
                              {ap.name}
                              {ap.isCorresponding ? "*" : ""}
                            </span>
                            {ap.affiliation && <span>({ap.affiliation})</span>}
                          </span>
                        ))
                    : selectedNode.item.authors.slice(0, 6).join(", ")}
                </div>

                {selectedNode.item.aiTldr && (
                  <div className={styles.previewTldr}>
                    <strong>{t("tldrLabel")}</strong>
                    {selectedNode.item.aiTldr}
                  </div>
                )}

                {abstractExpanded && selectedNode.item.abstract && (
                  <p className={styles.previewAbstract}>
                    {selectedNode.item.abstract}
                  </p>
                )}

                <div className={styles.previewActions}>
                  {selectedNode.isSaved ? (
                    <Link href="/library" className="secondary">
                      <BookmarkCheck size={15} />
                      {t("inLibraryLink")}
                    </Link>
                  ) : (
                    <button
                      type="button"
                      className="primary"
                      disabled={savingId === selectedNode.item.id}
                      onClick={() => void handleSavePaper(selectedNode.item)}
                    >
                      {savingId === selectedNode.item.id ? (
                        <LoaderCircle className="animate-spin" />
                      ) : (
                        <Bookmark size={15} />
                      )}
                      {t("saveToLibraryBtn")}
                    </button>
                  )}

                  {selectedNode.item.externalUrl && (
                    <a
                      href={selectedNode.item.externalUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="secondary"
                    >
                      {t("viewOriginalLink")}
                      <ArrowUpRight size={15} />
                    </a>
                  )}

                  {selectedNode.item.abstract && (
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => setAbstractExpanded((v) => !v)}
                    >
                      {abstractExpanded ? (
                        <>
                          <ChevronUp size={15} />
                          {t("collapseAbstract")}
                        </>
                      ) : (
                        <>
                          <ChevronDown size={15} />
                          {t("expandAbstract")}
                        </>
                      )}
                    </button>
                  )}
                </div>
              </section>
            );
          })()}
      </div>
    </div>
  );
}
