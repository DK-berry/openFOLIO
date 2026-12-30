"use client";
import { localizeStarterDirection } from "../onboarding/topic-direction";

import {
  minYear as DEFAULT_MIN_YEAR,
  maxYear,
  listYears,
} from "@/shared/backfill-range";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  Archive,
  CalendarRange,
  Ellipsis,
  LoaderCircle,
  Radar,
  RefreshCw,
  Scale,
  ScatterChart,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import { useSWRConfig } from "swr";
import { z } from "zod";
import { backfillStatus, directionList, venueList } from "@/shared";
import { formatVenueTierLabel } from "@/shared/venue-badge";
import { localizeVenueTier } from "../triage/publication";
import { useLocale } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
import { request, useResource } from "../api";
import dynamic from "next/dynamic";
import { ToolbarPortal } from "../layout/toolbar-portal";
import { Dialog, Loading } from "../ui/feedback";
import { useSyncJobs, type BackfillStartOptions } from "../sync/sync-context";
import { Inbox } from "../triage/inbox";
import type { ScoreMode } from "../triage/feed-filter";
import { useToast } from "../ui/feedback";
import { Select } from "../ui/select";
const EvolutionTimeline = dynamic(
  () => import("./evolution-timeline").then((mod) => mod.EvolutionTimeline),
  { ssr: false, loading: () => <Loading /> },
);
import {
  YearRangePicker,
  computeApiYear,
  computeYearRange,
  parseYearFilter,
  resolveRangeBounds,
  type YearFilter,
} from "./year-range-picker";
import { YearCoverageStrip } from "./year-coverage-strip";
import styles from "./backfill.module.css";

type BackfillViewMode = "swipe" | "list" | "timeline";

const compactQuery = "(max-width: 900px)";
function subscribeToWidth(update: () => void) {
  const query = window.matchMedia(compactQuery);
  query.addEventListener("change", update);
  return () => query.removeEventListener("change", update);
}

const BACKFILL_STATE_KEY = "openfolio:backfill-state";

type StoredBackfillState = {
  viewMode?: BackfillViewMode;
  year?: YearFilter;
  directionId?: string;
  venueId?: string;
};

function readStoredBackfillState(): StoredBackfillState | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(BACKFILL_STATE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object"
      ? (parsed as StoredBackfillState)
      : null;
  } catch {
    return null;
  }
}

const yearNumberToFilter = (year: number) => String(year);

const recalibrateResultSchema = z.object({
  updated: z.number().int().nonnegative(),
  highBefore: z.number().int().nonnegative(),
  highAfter: z.number().int().nonnegative(),
});

export function BackfillView() {
  const { locale } = useLocale();
  const t = useT("backfill");
  const inboxText = useT("triage");
  const compact = useSyncExternalStore(
    subscribeToWidth,
    () => window.matchMedia(compactQuery).matches,
    () => false,
  );
  const toast = useToast();
  const manageRef = useRef<HTMLDetailsElement>(null);
  const filterButtonRef = useRef<HTMLButtonElement>(null);
  const barRef = useRef<HTMLElement>(null);
  const restoredBackfillRef = useRef(false);
  const { mutate } = useSWRConfig();

  const [viewMode, setViewMode] = useState<BackfillViewMode>("swipe");
  const [year, setYear] = useState<YearFilter>("all");
  const [directionId, setDirectionId] = useState("");
  const [venueId, setVenueId] = useState("");
  const [directionQuery, setDirectionQuery] = useState("");
  const [venueQuery, setVenueQuery] = useState("");
  const [coverageExpanded, setCoverageExpanded] = useState(false);
  const [recalibrating, setRecalibrating] = useState(false);

  useEffect(() => {
    if (!coverageExpanded || compact) return;
    function onPointerDown(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !barRef.current?.contains(event.target)
      ) {
        setCoverageExpanded(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setCoverageExpanded(false);
    }
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [coverageExpanded, compact]);

  const statusUrl = venueId
    ? `/api/backfill/status?venueId=${encodeURIComponent(venueId)}`
    : "/api/backfill/status";
  const statusRes = useResource(statusUrl, backfillStatus);
  const minY = statusRes.data?.minYear ?? DEFAULT_MIN_YEAR;
  const lastYear = statusRes.data?.maxYear ?? maxYear();
  const rangeLabel = `${minY}–${lastYear}`;

  const directionsRes = useResource("/api/directions", directionList);
  const venuesRes = useResource("/api/venues", venueList);
  const { startBackfill, isSyncingBackfill } = useSyncJobs();

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const rawFrom = params.get("fromYear") ?? params.get("yearFrom");
    const rawTo = params.get("toYear") ?? params.get("yearTo");
    const parsedYear =
      rawFrom && rawTo
        ? parseYearFilter(`${rawFrom}-${rawTo}`)
        : parseYearFilter(params.get("year"));
    const direction = params.get("direction")?.trim() ?? "";
    const venue = params.get("venue")?.trim() ?? "";
    const hasExplicitParams = Boolean(parsedYear || direction || venue);
    const saved = hasExplicitParams ? null : readStoredBackfillState();
    const frame = requestAnimationFrame(() => {
      if (saved) {
        if (
          saved.viewMode === "swipe" ||
          saved.viewMode === "list" ||
          saved.viewMode === "timeline"
        ) {
          setViewMode(saved.viewMode);
        }
        if (saved.year) {
          const validSavedYear = parseYearFilter(saved.year);
          if (validSavedYear) setYear(validSavedYear);
        }
        if (typeof saved.directionId === "string") {
          setDirectionId(saved.directionId);
        }
        if (typeof saved.venueId === "string") {
          setVenueId(saved.venueId);
        }
      }
      if (parsedYear) setYear(parsedYear);
      if (direction) setDirectionQuery(direction);
      if (venue) setVenueQuery(venue);
      restoredBackfillRef.current = true;
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    if (!restoredBackfillRef.current || typeof window === "undefined") return;
    try {
      window.sessionStorage.setItem(
        BACKFILL_STATE_KEY,
        JSON.stringify({
          viewMode,
          year,
          directionId,
          venueId,
        } satisfies StoredBackfillState),
      );
    } catch {
      // Ignore storage quota restrictions
    }
  }, [viewMode, year, directionId, venueId]);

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

  const [selectedFrom, selectedTo] = resolveRangeBounds(year, minY, lastYear);

  function triggerRangeBackfill(
    fromYear: number,
    toYear: number,
    options?: { missingOnly?: boolean; includeClassics?: boolean },
  ) {
    void startBackfill({
      mode: "exhaustive_venue_sweep",
      fromYear,
      toYear,
      ...(options?.missingOnly ? { missingOnly: true } : {}),
      ...(options?.includeClassics ? { includeClassics: true } : {}),
      ...(directionId ? { directionIds: [directionId] } : {}),
      ...(venueId ? { venueIds: [venueId] } : {}),
    } satisfies BackfillStartOptions);
  }

  function triggerFullBackfill() {
    triggerRangeBackfill(minY, lastYear, { includeClassics: true });
  }

  function triggerCurrentSweep() {
    triggerRangeBackfill(lastYear, lastYear);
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
            key === "/api/backfill/status" ||
            key.startsWith("/api/backfill/status?")),
        undefined,
        { revalidate: true },
      );
      window.dispatchEvent(new Event("folio:sync-completed"));
      toast(
        t("recalibratedToast", {
          before: res.highBefore,
          after: res.highAfter,
        }),
      );
    } catch {
      toast(t("recalibrateFailedToast"), true);
    } finally {
      setRecalibrating(false);
    }
  }

  const stats = statusRes.data;
  const recentCount = listYears(Math.max(minY, lastYear - 2), lastYear).reduce(
    (sum, y) => sum + (stats?.yearHistogram?.[String(y)] ?? 0),
    0,
  );
  const historicalCount = Math.max(0, (stats?.total ?? 0) - recentCount);
  const recentLabel = `${Math.max(minY, lastYear - 2)}–${lastYear}`;
  const historicalLabel = `${minY}–${Math.max(minY, lastYear - 3)}`;
  const totalYearsCount = Math.max(1, lastYear - minY + 1);
  const coveredYearsCount = stats?.yearCoverage
    ? stats.yearCoverage.filter(
        (entry) =>
          entry.status === "complete" ||
          entry.status === "partial" ||
          entry.paperCount > 0,
      ).length
    : Object.values(stats?.yearHistogram ?? {}).filter((count) => count > 0)
        .length;

  const selectedVenueObj = venuesRes.data?.find((v) => v.id === venueId);
  const selectedRangeText =
    selectedFrom === selectedTo
      ? `${selectedFrom}`
      : `${selectedFrom}–${selectedTo}`;

  const unifiedModeSwitcher = compact ? (
    <Select
      size="sm"
      wrapperClassName={styles.modeSelect}
      aria-label={t("modeGroupAria")}
      data-backfill-mode-toggle="true"
      value={viewMode}
      onChange={(event) => setViewMode(event.target.value as BackfillViewMode)}
    >
      <option value="swipe">{t("modeSwipe")}</option>
      <option value="list">{t("modeList")}</option>
      <option value="timeline">{t("modeTimeline")}</option>
    </Select>
  ) : (
    <div
      className="tabs"
      role="group"
      aria-label={t("modeGroupAria")}
      data-backfill-mode-toggle="true"
    >
      <button
        type="button"
        aria-pressed={viewMode === "swipe"}
        onClick={() => setViewMode("swipe")}
      >
        {t("modeSwipe")}
      </button>
      <button
        type="button"
        aria-pressed={viewMode === "list"}
        onClick={() => setViewMode("list")}
      >
        {t("modeList")}
      </button>
      <button
        type="button"
        className={styles.timelineTabBtn}
        aria-pressed={viewMode === "timeline"}
        onClick={() => setViewMode("timeline")}
      >
        <ScatterChart size={13} aria-hidden="true" />
        {t("modeTimeline")}
      </button>
    </div>
  );

  const topSlot = (
    <section
      ref={barRef}
      className={styles.bar}
      aria-label={t("filterBarAria", { range: rangeLabel })}
    >
      <div className={styles.compactRow}>
        <YearRangePicker
          value={year}
          minYear={minY}
          maxYear={lastYear}
          onChange={setYear}
          coverageExpanded={coverageExpanded}
          onToggleCoverage={compact ? undefined : () => setCoverageExpanded((prev) => !prev)}
          coveredYearsCount={coveredYearsCount}
          totalYearsCount={totalYearsCount}
        />

        <div className={styles.selectGroup}>
          {viewMode !== "timeline" &&
            directionsRes.data &&
            directionsRes.data.length > 0 && (
              <Select
                size="md"
                active={Boolean(directionId)}
                wrapperClassName={styles.dirSelectWrap}
                aria-label={t("filterDirectionAria")}
                value={directionId}
                onChange={(e) => setDirectionId(e.target.value)}
              >
                <option value="">
                  {t("allDirectionsOption", {
                    count: directionsRes.data.length,
                  })}
                </option>
                {directionsRes.data.map((d) => (
                  <option key={d.id} value={d.id}>
                    {localizeStarterDirection(d, locale).name}
                  </option>
                ))}
              </Select>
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
                <Select
                  size="md"
                  active={Boolean(venueId)}
                  wrapperClassName={styles.dirSelectWrap}
                  aria-label={t("filterVenueAria")}
                  value={venueId}
                  onChange={(e) => setVenueId(e.target.value)}
                >
                  <option value="">
                    {t(compact ? "allVenuesCompact" : "allVenuesOption", {
                      count: venuesRes.data.length,
                    })}
                  </option>
                  {confVenues.length > 0 && (
                    <optgroup
                      label={t("groupConferences", { count: confVenues.length })}
                    >
                      {confVenues.map((v) => {
                        const tier = localizeVenueTier(
                          formatVenueTierLabel(v.rankValue, v.abbr),
                          locale,
                        );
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
                    <optgroup
                      label={t("groupJournals", { count: journalVenues.length })}
                    >
                      {journalVenues.map((v) => {
                        const tier = localizeVenueTier(
                          formatVenueTierLabel(v.rankValue, v.abbr),
                          locale,
                        );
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
                    <optgroup
                      label={t("groupPreprintsFeeds", {
                        count: otherVenues.length,
                      })}
                    >
                      {otherVenues.map((v) => {
                        const tier = localizeVenueTier(
                          formatVenueTierLabel(v.rankValue, v.abbr),
                          locale,
                        );
                        return (
                          <option key={v.id} value={v.id}>
                            {v.abbr}
                            {tier ? ` · ${tier}` : ""}
                          </option>
                        );
                      })}
                    </optgroup>
                  )}
                </Select>
              );
            })()}

          {statusRes.error ? (
            <span
              className={styles.compactMetrics}
              data-backfill-metrics="error"
              role="alert"
            >
              {t("metricsLoadFailed")}{" "}
              <button
                type="button"
                className="chip-toggle"
                onClick={() => void statusRes.mutate()}
              >
                {t("retry")}
              </button>
            </span>
          ) : !stats ? (
            <span
              className={styles.compactMetrics}
              data-backfill-metrics="loading"
              role="status"
            >
              {t("metricsLoading")}
            </span>
          ) : (
            <span
              className={styles.compactMetrics}
              data-backfill-metrics="true"
              title={t("metricsTitle", {
                recentLabel,
                recent: recentCount,
                histLabel: historicalLabel,
                hist: historicalCount,
                classics: stats.classics,
                total: stats.total,
              })}
            >
              {recentLabel} <strong>{recentCount}</strong> · {historicalLabel}{" "}
              <strong>{historicalCount}</strong> · {t("metricsClassicLabel")}{" "}
              <strong>{stats.classics}</strong>
            </span>
          )}
        </div>
      </div>

      {coverageExpanded && (
        <YearCoverageStrip
          minYear={minY}
          maxYear={lastYear}
          coverage={stats?.yearCoverage}
          yearHistogram={stats?.yearHistogram}
          selectedFrom={selectedFrom}
          selectedTo={selectedTo}
          isAllOrClassic={year === "all" || year === "classic"}
          venueLabel={selectedVenueObj?.abbr}
          isSyncingBackfill={isSyncingBackfill}
          onSelectYear={(yr) => {
            const next = yearNumberToFilter(yr);
            setYear((prev) => (prev === next ? "all" : next));
            if (!compact) setCoverageExpanded(false);
          }}
          onBackfillRange={(fromY, toY) =>
            triggerRangeBackfill(fromY, toY, { includeClassics: true })
          }
          onBackfillMissing={(fromY, toY) =>
            triggerRangeBackfill(fromY, toY, { missingOnly: true })
          }
        />
      )}
    </section>
  );

  function compactFilters(
    score?: ScoreMode,
    selectScore?: (next: ScoreMode) => void,
  ) {
    const selectedDirection =
      viewMode !== "timeline" &&
      directionsRes.data?.find((d) => d.id === directionId);
    const range = year === "classic" ? t("quickClassic") : selectedRangeText;
    const filters = [
      selectedDirection &&
        localizeStarterDirection(selectedDirection, locale).name,
      selectedVenueObj?.abbr,
      score === "top" && inboxText("scoreTop"),
      score === "all" && inboxText("scoreAll"),
    ].filter(Boolean);
    const summary = [range, ...filters].join(" · ");
    const close = () => {
      setCoverageExpanded(false);
      requestAnimationFrame(() => filterButtonRef.current?.focus());
    };
    return (
      <>
        <button
          ref={filterButtonRef}
          type="button"
          className={`popover-btn ${styles.filterButton}`}
          data-backfill-filters="true"
          data-active={year !== "all" || filters.length > 0}
          aria-haspopup="dialog"
          aria-expanded={coverageExpanded}
          aria-label={`${t("filtersAndCoverage")} · ${summary}`}
          title={`${t("filtersAndCoverage")} · ${summary}`}
          onClick={() => setCoverageExpanded(true)}
        >
          <SlidersHorizontal size={14} aria-hidden="true" />
          {inboxText("filterButton")}
          <span>
            {range}
            {filters.length > 0 && ` +${filters.length}`}
          </span>
        </button>
        {coverageExpanded && (
          <Dialog title={t("filtersAndCoverage")} close={close}>
            <div
              className={styles.filterPanel}
              data-backfill-filter-panel="true"
            >
              <p aria-live="polite">{summary}</p>
              {selectScore && (
                <label className={styles.scoreRow}>
                  {inboxText("relevanceSectionTitle")}
                  <Select
                    value={score}
                    onChange={(event) =>
                      selectScore(event.target.value as ScoreMode)
                    }
                  >
                    <option value="curated">{inboxText("scoreCurated")}</option>
                    <option value="top">{inboxText("scoreTop")}</option>
                    <option value="all">{inboxText("scoreAll")}</option>
                  </Select>
                </label>
              )}
              {topSlot}
              <div className={styles.filterFooter}>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    setYear("all");
                    if (viewMode !== "timeline") setDirectionId("");
                    setVenueId("");
                    selectScore?.("curated");
                  }}
                >
                  {inboxText("resetFilters")}
                </button>
                <button type="button" className="primary" onClick={close}>
                  {t("done")}
                </button>
              </div>
            </div>
          </Dialog>
        )}
      </>
    );
  }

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
      <summary
        className="popover-btn"
        title={t("manageTitle")}
        aria-label={t("manageTitle")}
      >
        <Ellipsis size={15} aria-hidden="true" />
        <span>{t("manageTitle")}</span>
      </summary>
      <div className={styles.managementMenu} aria-label={t("manageMenuAria")}>
        <button
          type="button"
          disabled={isSyncingBackfill}
          data-range-backfill-btn="true"
          onClick={() => {
            if (manageRef.current) manageRef.current.open = false;
            triggerRangeBackfill(selectedFrom, selectedTo, {
              includeClassics: year === "all" || year === "classic",
            });
          }}
        >
          <CalendarRange size={14} />{" "}
          {t("actionBackfillSelected", { range: selectedRangeText })}
        </button>
        <button
          type="button"
          disabled={isSyncingBackfill}
          data-missing-backfill-btn="true"
          onClick={() => {
            if (manageRef.current) manageRef.current.open = false;
            triggerRangeBackfill(selectedFrom, selectedTo, {
              missingOnly: true,
            });
          }}
        >
          <Sparkles size={14} />{" "}
          {t("actionBackfillMissing", { range: selectedRangeText })}
        </button>
        <button
          type="button"
          disabled={isSyncingBackfill}
          data-exhaustive-backfill-btn="true"
          onClick={() => {
            if (manageRef.current) manageRef.current.open = false;
            triggerCurrentSweep();
          }}
        >
          <Radar size={14} /> {t("actionCurrentSweep", { year: String(lastYear) })}
        </button>
        <button
          type="button"
          disabled={isSyncingBackfill}
          data-deep-backfill-btn="true"
          onClick={() => {
            if (manageRef.current) manageRef.current.open = false;
            triggerFullBackfill();
          }}
        >
          <RefreshCw size={14} />{" "}
          {t("actionFullBackfill", { range: rangeLabel })}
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
          {t("actionRecalibrate")}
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
            {compact && compactFilters()}
            <div className={styles.timelineToolbarRight}>{primaryAction}</div>
          </div>
        </ToolbarPortal>
        {!compact && topSlot}
        <EvolutionTimeline
          directions={directionsRes.data ?? []}
          venues={venuesRes.data ?? []}
          yearFilter={computeApiYear(year)}
          yearRange={computeYearRange(year)}
          externalDirection={""}
          externalVenue={venueId}
          onTriggerBackfill={triggerFullBackfill}
          onSelectYear={(yr) => {
            setYear(yearNumberToFilter(yr));
            setViewMode("list");
          }}
          isSyncingBackfill={isSyncingBackfill}
        />
      </>
    );
  }

  const inbox = (
    <Inbox
      streamMode="backfill"
      yearFilter={computeApiYear(year)}
      yearRange={computeYearRange(year)}
      externalDirection={directionId}
      externalVenue={venueId}
      controlledViewMode={viewMode}
      hideViewModeToggle={true}
      toolbarLeftExtra={unifiedModeSwitcher}
      renderBackfillFilter={compact ? compactFilters : undefined}
      primaryToolbarAction={primaryAction}
      onSyncOverride={triggerFullBackfill}
      syncBusyOverride={isSyncingBackfill}
      emptyTitle={t("emptyTitle")}
      emptyDescription={t("emptyDesc", { range: rangeLabel })}
      emptyAction={
        <div className={styles.emptyActions}>
          <button
            type="button"
            className="primary"
            disabled={isSyncingBackfill}
            onClick={triggerCurrentSweep}
          >
            <Radar size={16} />
            {t("actionCurrentSweep", { year: String(lastYear) })}
          </button>
          <button
            type="button"
            className="secondary"
            disabled={isSyncingBackfill}
            onClick={() =>
              triggerRangeBackfill(selectedFrom, selectedTo, {
                includeClassics: true,
              })
            }
          >
            <Archive size={16} />
            {t("deepBackfillRangeBtn", { range: selectedRangeText })}
          </button>
        </div>
      }
      completionTitle={t("completionTitle")}
      refreshLabel={t("continueDeepBackfill")}
    />
  );
  return (
    <>
      {!compact && topSlot}
      {inbox}
    </>
  );
}
