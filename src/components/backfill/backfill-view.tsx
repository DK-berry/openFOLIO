"use client";

import { useEffect, useRef, useState } from "react";
import {
  Archive,
  LoaderCircle,
  Ellipsis,
  Radar,
  RefreshCw,
  Scale,
  ScatterChart,
} from "lucide-react";
import { useSWRConfig } from "swr";
import { z } from "zod";
import { backfillStatus, directionList, venueList } from "@/shared";
import { formatVenueTierLabel } from "@/shared/venue-badge";
import { request, useResource } from "../api";
import { ToolbarPortal } from "../layout/workspace";
import { useSyncJobs, type BackfillStartOptions } from "../sync/sync-context";
import { Inbox } from "../triage/inbox";
import { useToast } from "../ui/feedback";
import { EvolutionTimeline } from "./evolution-timeline";
import styles from "./backfill.module.css";

type BackfillViewMode = "swipe" | "list" | "timeline";

type YearFilter =
  "all" | "2026" | "2025" | "2024" | "2021-2023" | "2015-2020" | "classic";

const YEAR_OPTIONS: Array<[YearFilter, string]> = [
  ["all", "全部"],
  ["2026", "2026"],
  ["2025", "2025"],
  ["2024", "2024"],
  ["2021-2023", "2021–2023"],
  ["2015-2020", "2015–2020"],
  ["classic", "高引经典"],
];

const recalibrateResultSchema = z.object({
  updated: z.number().int().nonnegative(),
  highBefore: z.number().int().nonnegative(),
  highAfter: z.number().int().nonnegative(),
});

function computeYearRange(filter: YearFilter): [number, number] | undefined {
  if (filter === "2021-2023") return [2021, 2023];
  if (filter === "2015-2020") return [2015, 2020];
  return undefined;
}

function computeApiYear(filter: YearFilter): string | undefined {
  if (
    filter === "2026" ||
    filter === "2025" ||
    filter === "2024" ||
    filter === "classic"
  ) {
    return filter;
  }
  return undefined;
}

function yearNumberToFilter(yr: number): YearFilter {
  if (yr >= 2026) return "2026";
  if (yr === 2025) return "2025";
  if (yr === 2024) return "2024";
  if (yr >= 2021) return "2021-2023";
  return "2015-2020";
}

function parseYearFilter(raw: string | null): YearFilter | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  const exact = YEAR_OPTIONS.find(([key]) => key.toLowerCase() === trimmed);
  if (exact) return exact[0];
  if (/^\d{4}$/.test(trimmed)) {
    const numeric = Number(trimmed);
    if (numeric >= 2000 && numeric <= 2030) return yearNumberToFilter(numeric);
  }
  return null;
}

export function BackfillView() {
  const toast = useToast();
  const manageRef = useRef<HTMLDetailsElement>(null);
  const { mutate } = useSWRConfig();
  const statusRes = useResource("/api/backfill/status", backfillStatus);
  const directionsRes = useResource("/api/directions", directionList);
  const venuesRes = useResource("/api/venues", venueList);
  const { startBackfill, isSyncingBackfill } = useSyncJobs();

  const [viewMode, setViewMode] = useState<BackfillViewMode>("swipe");
  const [year, setYear] = useState<YearFilter>("all");
  const [directionId, setDirectionId] = useState("");
  const [venueId, setVenueId] = useState("");
  const [directionQuery, setDirectionQuery] = useState("");
  const [venueQuery, setVenueQuery] = useState("");
  const [recalibrating, setRecalibrating] = useState(false);

  // Read deep-link filters from ?year=&venue=&direction= after mount so /backfill
  // keeps prerendering cleanly without requiring a Suspense boundary.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const parsedYear = parseYearFilter(params.get("year"));
    const direction = params.get("direction")?.trim() ?? "";
    const venue = params.get("venue")?.trim() ?? "";
    const frame = requestAnimationFrame(() => {
      if (parsedYear) setYear(parsedYear);
      if (direction) setDirectionQuery(direction);
      if (venue) setVenueQuery(venue);
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    if (!venueQuery || !venuesRes.data?.length) return;
    const needle = venueQuery.toLowerCase();
    const match = venuesRes.data.find(
      (venue) =>
        venue.id.toLowerCase() === needle ||
        venue.abbr.trim().toLowerCase() === needle,
    );
    if (!match) return;
    const frame = requestAnimationFrame(() => {
      setVenueId(match.id);
      setVenueQuery("");
    });
    return () => cancelAnimationFrame(frame);
  }, [venueQuery, venuesRes.data]);

  useEffect(() => {
    if (!directionQuery || !directionsRes.data?.length) return;
    const needle = directionQuery.toLowerCase();
    const match = directionsRes.data.find(
      (direction) =>
        direction.id.toLowerCase() === needle ||
        direction.slug.toLowerCase() === needle ||
        direction.name.trim().toLowerCase() === needle,
    );
    if (!match) return;
    const frame = requestAnimationFrame(() => {
      setDirectionId(match.id);
      setDirectionQuery("");
    });
    return () => cancelAnimationFrame(frame);
  }, [directionQuery, directionsRes.data]);

  useEffect(() => {
    function onSyncDone() {
      void statusRes.mutate();
    }
    window.addEventListener("folio:sync-completed", onSyncDone);
    return () => window.removeEventListener("folio:sync-completed", onSyncDone);
  }, [statusRes]);

  function triggerBackfill() {
    void startBackfill({
      mode: "exhaustive_venue_sweep",
      yearFrom: 2015,
      yearTo: 2026,
      includeClassics: true,
      ...(directionId ? { directionIds: [directionId] } : {}),
      ...(venueId ? { venueIds: [venueId] } : {}),
    } satisfies BackfillStartOptions);
  }

  function triggerExhaustive2026Sweep() {
    void startBackfill({
      yearFrom: 2026,
      yearTo: 2026,
      mode: "exhaustive_venue_sweep",
      ...(directionId ? { directionIds: [directionId] } : {}),
      ...(venueId ? { venueIds: [venueId] } : {}),
    } satisfies BackfillStartOptions);
  }

  async function triggerRecalibrate() {
    if (recalibrating) return;
    setRecalibrating(true);
    try {
      const res = await request(
        "/api/radar/recalibrate",
        recalibrateResultSchema,
        "POST",
        {},
      );
      await mutate(
        (key) =>
          typeof key === "string" &&
          (key === "/api/radar" ||
            key.startsWith("/api/radar?") ||
            key === "/api/backfill/status"),
        undefined,
        { revalidate: true },
      );
      window.dispatchEvent(new Event("folio:sync-completed"));
      toast(
        `已重校：高相关论文从 ${res.highBefore} 篇更新为 ${res.highAfter} 篇`,
      );
    } catch {
      toast("重校相关性失败，请稍后重试", true);
    } finally {
      setRecalibrating(false);
    }
  }

  const stats = statusRes.data;
  const recentCount =
    (stats?.byYear["2026"] ?? 0) +
    (stats?.byYear["2025"] ?? 0) +
    (stats?.byYear["2024"] ?? 0);
  const historicalCount = stats?.byYear.pre2024 ?? 0;

  // Unified single 3-segment switcher: 刷流 | 列表 | 十年演进图
  const unifiedModeSwitcher = (
    <div
      className="tabs"
      role="group"
      aria-label="补档视图模式"
      data-backfill-mode-toggle="true"
    >
      <button
        type="button"
        aria-pressed={viewMode === "swipe"}
        onClick={() => setViewMode("swipe")}
      >
        刷流
      </button>
      <button
        type="button"
        aria-pressed={viewMode === "list"}
        onClick={() => setViewMode("list")}
      >
        列表
      </button>
      <button
        type="button"
        className={styles.timelineTabBtn}
        aria-pressed={viewMode === "timeline"}
        onClick={() => setViewMode("timeline")}
      >
        <ScatterChart size={13} aria-hidden="true" />
        十年演进图
      </button>
    </div>
  );

  // Single compact sub-bar row (replaces 3 stacked rows, saving ~100px vertical height)
  const topSlot = (
    <section className={styles.bar} aria-label="2015–2026 补档筛选栏">
      <div className={styles.compactRow}>
        <div
          className={styles.yearTabs}
          role="group"
          aria-label="按年份区间或经典筛选"
        >
          {YEAR_OPTIONS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={styles.yearTab}
              aria-pressed={year === key}
              onClick={() => setYear(key)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className={styles.selectGroup}>
          {/* Hide duplicate direction dropdown in timeline mode where chart legend filters directions */}
          {viewMode !== "timeline" &&
            directionsRes.data &&
            directionsRes.data.length > 0 && (
              <select
                className={styles.dirSelect}
                aria-label="按研究方向筛选补档"
                value={directionId}
                onChange={(e) => setDirectionId(e.target.value)}
              >
                <option value="">
                  全部研究方向 ({directionsRes.data.length})
                </option>
                {directionsRes.data.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            )}

          {venuesRes.data &&
            venuesRes.data.length > 0 &&
            (() => {
              const confVenues = venuesRes.data.filter(
                (v) => v.kind === "conference",
              );
              const journalVenues = venuesRes.data.filter(
                (v) => v.kind === "journal",
              );
              const otherVenues = venuesRes.data.filter(
                (v) => v.kind !== "conference" && v.kind !== "journal",
              );
              return (
                <select
                  className={styles.dirSelect}
                  aria-label="按刊会筛选补档"
                  value={venueId}
                  onChange={(e) => setVenueId(e.target.value)}
                >
                  <option value="">
                    全部白名单刊会 ({venuesRes.data.length})
                  </option>
                  {confVenues.length > 0 && (
                    <optgroup label={`学术会议 (${confVenues.length})`}>
                      {confVenues.map((v) => {
                        const tier = formatVenueTierLabel(v.rankValue, v.abbr);
                        return (
                          <option key={v.id} value={v.id}>
                            {v.abbr}
                            {tier ? ` · ${tier}` : ""}
                          </option>
                        );
                      })}
                    </optgroup>
                  )}
                  {journalVenues.length > 0 && (
                    <optgroup label={`学术期刊 (${journalVenues.length})`}>
                      {journalVenues.map((v) => {
                        const tier = formatVenueTierLabel(v.rankValue, v.abbr);
                        return (
                          <option key={v.id} value={v.id}>
                            {v.abbr}
                            {tier ? ` · ${tier}` : ""}
                          </option>
                        );
                      })}
                    </optgroup>
                  )}
                  {otherVenues.length > 0 && (
                    <optgroup label={`预印本与追踪刊会 (${otherVenues.length})`}>
                      {otherVenues.map((v) => {
                        const tier = formatVenueTierLabel(v.rankValue, v.abbr);
                        return (
                          <option key={v.id} value={v.id}>
                            {v.abbr}
                            {tier ? ` · ${tier}` : ""}
                          </option>
                        );
                      })}
                    </optgroup>
                  )}
                </select>
              );
            })()}

          {statusRes.error ? (
            <span
              className={styles.compactMetrics}
              data-backfill-metrics="error"
              role="alert"
            >
              统计加载失败{" "}
              <button
                type="button"
                className="chip-toggle"
                onClick={() => void statusRes.mutate()}
              >
                重试
              </button>
            </span>
          ) : !stats ? (
            <span
              className={styles.compactMetrics}
              data-backfill-metrics="loading"
              role="status"
            >
              统计加载中…
            </span>
          ) : (
            <span
              className={styles.compactMetrics}
              data-backfill-metrics="true"
              title={`2024–2026: ${recentCount} · 2015–2023: ${historicalCount} · 高引经典: ${stats.classics} · 总计: ${stats.total}`}
            >
              2024–2026 <strong>{recentCount}</strong> · 2015–2023{" "}
              <strong>{historicalCount}</strong> · 经典{" "}
              <strong>{stats.classics}</strong>
            </span>
          )}
        </div>
      </div>
    </section>
  );

  const primaryAction = (
    <details
      className={styles.management}
      ref={manageRef}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget))
          event.currentTarget.open = false;
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && event.currentTarget.open) {
          event.stopPropagation();
          event.currentTarget.open = false;
          event.currentTarget.querySelector("summary")?.focus();
        }
      }}
    >
      <summary className="popover-btn" title="补档管理" aria-label="补档管理">
        <Ellipsis size={15} aria-hidden="true" />
        <span className={styles.managementLabel}>补档管理</span>
      </summary>
      <div className={styles.managementMenu} aria-label="补档管理操作">
        <button
          type="button"
          disabled={isSyncingBackfill}
          data-exhaustive-backfill-btn="true"
          onClick={() => {
            if (manageRef.current) manageRef.current.open = false;
            triggerExhaustive2026Sweep();
          }}
        >
          <Radar size={14} /> 全刊零遗漏补档 (2026)
        </button>
        <button
          type="button"
          disabled={isSyncingBackfill}
          data-deep-backfill-btn="true"
          onClick={() => {
            if (manageRef.current) manageRef.current.open = false;
            triggerBackfill();
          }}
        >
          <RefreshCw size={14} /> 2015–2026 深度补档
        </button>
        <button
          type="button"
          disabled={recalibrating || isSyncingBackfill}
          data-recalibrate-btn="true"
          onClick={() => {
            if (manageRef.current) manageRef.current.open = false;
            void triggerRecalibrate();
          }}
        >
          {recalibrating ? (
            <LoaderCircle size={14} className="animate-spin" />
          ) : (
            <Scale size={14} />
          )}
          重校相关性
        </button>
      </div>
    </details>
  );

  if (viewMode === "timeline") {
    return (
      <>
        <ToolbarPortal>
          <div className={styles.timelineToolbar}>
            {unifiedModeSwitcher}
            <div className={styles.timelineToolbarRight}>{primaryAction}</div>
          </div>
        </ToolbarPortal>
        {topSlot}
        <EvolutionTimeline
          directions={directionsRes.data ?? []}
          venues={venuesRes.data ?? []}
          yearFilter={computeApiYear(year)}
          yearRange={computeYearRange(year)}
          externalDirection={""}
          externalVenue={venueId}
          onTriggerBackfill={triggerBackfill}
          onSelectYear={(yr) => {
            setYear(yearNumberToFilter(yr));
            setViewMode("list");
          }}
          isSyncingBackfill={isSyncingBackfill}
        />
      </>
    );
  }

  return (
    <Inbox
      streamMode="backfill"
      yearFilter={computeApiYear(year)}
      yearRange={computeYearRange(year)}
      externalDirection={directionId}
      externalVenue={venueId}
      controlledViewMode={viewMode}
      hideViewModeToggle={true}
      toolbarLeftExtra={unifiedModeSwitcher}
      topSlot={topSlot}
      primaryToolbarAction={primaryAction}
      onSyncOverride={triggerBackfill}
      syncBusyOverride={isSyncingBackfill}
      emptyTitle="还没有历史补档论文"
      emptyDescription="点击「当前来源补档 (2026)」或「2015–2026 深度补档」，按年份与白名单刊会批量拉取核心文献；也可在「会议与期刊」中对单个刊会一键补档。"
      emptyAction={
        <div className={styles.emptyActions}>
          <button
            type="button"
            className="primary"
            disabled={isSyncingBackfill}
            onClick={triggerExhaustive2026Sweep}
          >
            <Radar size={16} />
            当前来源补档 (2026)
          </button>
          <button
            type="button"
            className="secondary"
            disabled={isSyncingBackfill}
            onClick={triggerBackfill}
          >
            <Archive size={16} />
            2015–2026 深度补档
          </button>
        </div>
      }
      completionTitle="当前补档论文已全部审阅完"
      refreshLabel="继续深度补档"
    />
  );
}
