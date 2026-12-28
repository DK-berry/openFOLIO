"use client";
import { localizeStarterDirection } from "../onboarding/topic-direction";

import { useEffect, useMemo, useRef, useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import { Search } from "lucide-react";
import { z } from "zod";
import { directionList } from "@/shared";
import { minYear } from "@/shared/backfill-range";
import type { Insights } from "@/server/analytics/insights";
import { useFormat, useLocale } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
import { request, useResource } from "../api";
import { ToolbarPortal } from "../layout/toolbar-portal";
import { LoadError, Loading } from "../ui/feedback";
import { Select } from "../ui/select";
import { ScholarDetail, VenueDetail } from "./insights-detail";
import {
  formatCount,
  ScholarMatrix,
  ScholarRanking,
  VenueMatrix,
  VenueRanking,
} from "./insights-tables";
import { ScholarsView } from "./scholars-view";
import styles from "./insights.module.css";

export type InsightsView = "venues" | "scholars" | "graph";
export type InsightsVenueType = "all" | "conference" | "journal";
export type InsightsScholarScope = "all" | "followed";

const insightsResponse = z.custom<Insights>();
const FIRST_YEAR = minYear;

export type InsightsFilterState = {
  view: InsightsView;
  yearRange: string;
  directionId: string;
  venueType: InsightsVenueType;
  scholarScope: InsightsScholarScope;
  q: string;
};

export function parseInsightsSearchParams(search: string): InsightsFilterState {
  const params = new URLSearchParams(search);
  const rawView = params.get("view");
  const view: InsightsView =
    rawView === "scholars" || rawView === "graph" ? rawView : "venues";
  const rawYear = params.get("yearRange")?.trim() ?? "all";
  const yearRange =
    rawYear === "all" ||
    rawYear === "recent3" ||
    rawYear === "pre2024" ||
    /^\d{4}$/.test(rawYear)
      ? rawYear
      : "all";
  const directionId = params.get("directionId")?.trim() ?? "";
  const rawVenueType = params.get("venueType");
  const venueType: InsightsVenueType =
    rawVenueType === "conference" || rawVenueType === "journal"
      ? rawVenueType
      : "all";
  const rawScope = params.get("scholarScope");
  const scholarScope: InsightsScholarScope =
    rawScope === "followed" ? "followed" : "all";
  const q = params.get("q")?.trim() ?? "";
  return { view, yearRange, directionId, venueType, scholarScope, q };
}

export function buildInsightsPageQuery(state: InsightsFilterState): string {
  const params = new URLSearchParams();
  if (state.view !== "venues") params.set("view", state.view);
  if (state.yearRange && state.yearRange !== "all") {
    params.set("yearRange", state.yearRange);
  }
  if (state.directionId) params.set("directionId", state.directionId);
  if (state.venueType !== "all") params.set("venueType", state.venueType);
  if (state.view === "scholars") {
    if (state.scholarScope !== "all") {
      params.set("scholarScope", state.scholarScope);
    }
    if (state.q.trim()) params.set("q", state.q.trim());
  }
  return params.toString();
}

export function buildInsightsApiUrl(state: InsightsFilterState): string | null {
  if (state.view === "graph") return null;
  const params = new URLSearchParams();
  if (state.yearRange && state.yearRange !== "all") {
    params.set("yearRange", state.yearRange);
  }
  if (state.directionId) params.set("directionId", state.directionId);
  if (state.venueType !== "all") params.set("venueType", state.venueType);
  if (state.view === "scholars") {
    if (state.scholarScope !== "all") {
      params.set("scholarScope", state.scholarScope);
    }
    if (state.q.trim()) params.set("q", state.q.trim());
  }
  const qs = params.toString();
  return qs ? `/api/insights?${qs}` : "/api/insights";
}

export function deriveYearAxis(
  apiYears?: number[],
  activeYearRange?: string,
  fallbackMaxYear?: number,
): { options: string[]; allLabel: string } {
  const validApiYears = (apiYears ?? []).filter((y) => Number.isInteger(y));
  const selectedYear =
    activeYearRange && /^\d{4}$/.test(activeYearRange)
      ? Number(activeYearRange)
      : undefined;
  const maxYear = Math.max(
    validApiYears.length > 0
      ? Math.max(...validApiYears)
      : (fallbackMaxYear ?? new Date().getFullYear()),
    selectedYear ?? FIRST_YEAR,
  );
  const minYearVal = Math.min(
    FIRST_YEAR,
    validApiYears.length > 0 ? Math.min(...validApiYears) : FIRST_YEAR,
    selectedYear ?? FIRST_YEAR,
  );
  const options: string[] = [];
  for (let year = maxYear; year >= minYearVal; year -= 1) {
    options.push(String(year));
  }
  return { options, allLabel: `${minYearVal}–${maxYear}` };
}

function Overview({ summary }: { summary?: Insights["summary"] }) {
  const t = useT("scholars");
  const fmt = useFormat();
  const metrics = [
    [t("metricPapers"), summary && formatCount(summary.paperCount)],
    [t("metricVenues"), summary && formatCount(summary.venueCount)],
    [t("metricScholars"), summary && formatCount(summary.scholarCount)],
    [t("metricRecent3Share"), summary && fmt.percent(summary.recent3Share)],
  ] as const;
  return (
    <dl
      className={styles.overview}
      aria-label={t("overviewAria")}
      aria-live="polite"
    >
      {metrics.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

export function AcademicInsights() {
  const t = useT("scholars");
  const views: Record<InsightsView, string> = {
    venues: t("viewVenues"),
    scholars: t("viewScholars"),
    graph: t("viewGraph"),
  };
  const venueTypes: Record<InsightsVenueType, string> = {
    all: t("venueTypeAll"),
    conference: t("venueTypeConference"),
    journal: t("venueTypeJournal"),
  };
  const scopes: Record<InsightsScholarScope, string> = {
    all: t("scopeAll"),
    followed: t("scopeFollowed"),
  };

  const [view, setView] = useState<InsightsView>("venues");
  const [yearRange, setYearRange] = useState("all");
  const [directionId, setDirectionId] = useState("");
  const [venueType, setVenueType] = useState<InsightsVenueType>("all");
  const [scholarScope, setScholarScope] =
    useState<InsightsScholarScope>("all");
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [selected, setSelected] = useState<string>();
  const [knownYears, setKnownYears] = useState<number[]>([]);
  const urlReadyRef = useRef(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const applyFromLocation = () => {
      const parsed = parseInsightsSearchParams(window.location.search);
      setView(parsed.view);
      setYearRange(parsed.yearRange);
      setDirectionId(parsed.directionId);
      setVenueType(parsed.venueType);
      setScholarScope(parsed.scholarScope);
      setQuery(parsed.q);
      setDebouncedQuery(parsed.q);
      setSelected(undefined);
    };
    const raf = requestAnimationFrame(() => {
      applyFromLocation();
      urlReadyRef.current = true;
    });
    window.addEventListener("popstate", applyFromLocation);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("popstate", applyFromLocation);
    };
  }, []);

  useEffect(() => {
    const trimmed = query.trim();
    const timer = setTimeout(
      () => {
        setDebouncedQuery(trimmed);
      },
      trimmed ? 200 : 0,
    );
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    if (typeof window === "undefined" || !urlReadyRef.current) return;
    const qs = buildInsightsPageQuery({
      view,
      yearRange,
      directionId,
      venueType,
      scholarScope,
      q: debouncedQuery,
    });
    const nextUrl = qs
      ? `${window.location.pathname}?${qs}`
      : window.location.pathname;
    const currentUrl = `${window.location.pathname}${window.location.search}`;
    if (nextUrl !== currentUrl) {
      window.history.replaceState(window.history.state, "", nextUrl);
    }
  }, [view, yearRange, directionId, venueType, scholarScope, debouncedQuery]);

  const { locale } = useLocale();
  const { data: directions } = useResource("/api/directions", directionList);
  const insightsKey = buildInsightsApiUrl({
    view,
    yearRange,
    directionId,
    venueType,
    scholarScope,
    q: debouncedQuery,
  });
  const { mutate: mutateCache } = useSWRConfig();
  const { data, error, isValidating, mutate } = useSWR(
    insightsKey,
    (url) => request(url, insightsResponse),
    { shouldRetryOnError: false, keepPreviousData: true },
  );

  useEffect(() => {
    const incoming = data?.years;
    if (!incoming?.length) return;
    const raf = requestAnimationFrame(() => {
      setKnownYears((prev) => {
        const merged = new Set([...prev, ...incoming]);
        if (merged.size === prev.length) return prev;
        return Array.from(merged).sort((a, b) => a - b);
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [data?.years]);

  const yearAxis = useMemo(
    () =>
      deriveYearAxis(
        knownYears.length > 0 ? knownYears : data?.years,
        yearRange,
      ),
    [data?.years, knownYears, yearRange],
  );

  useEffect(() => {
    function refreshScholarStats() {
      void mutateCache(
        (key) =>
          typeof key === "string" &&
          (key === "/api/insights" || key.startsWith("/api/insights?")),
      );
    }

    window.addEventListener("folio:scholars-updated", refreshScholarStats);
    return () =>
      window.removeEventListener("folio:scholars-updated", refreshScholarStats);
  }, [mutateCache]);

  const selectedVenue =
    view === "venues"
      ? data?.venues.find((venue) => venue.venueId === selected)
      : undefined;
  const selectedScholar =
    view === "scholars"
      ? data?.scholars.find((scholar) => scholar.id === selected)
      : undefined;

  return (
    <>
      <ToolbarPortal>
        <div
          className={`tabs ${styles.toolbarTabs}`}
          role="group"
          aria-label={t("viewsToolbarAria")}
        >
          {(Object.keys(views) as InsightsView[]).map((key) => (
            <button
              type="button"
              key={key}
              aria-pressed={view === key}
              onClick={() => {
                setSelected(undefined);
                setView(key);
              }}
            >
              {views[key]}
            </button>
          ))}
        </div>
      </ToolbarPortal>
      {view === "graph" ? (
        <ScholarsView />
      ) : (
        <div className={styles.scroll}>
          <div className={styles.container}>
            <div
              className={styles.filters}
              role="group"
              aria-label={t("filtersAria")}
            >
              <label className={styles.select}>
                <span>{t("labelYear")}</span>
                <Select
                  size="sm"
                  variant="inline"
                  aria-label={t("yearRangeAria")}
                  value={yearRange}
                  onChange={(event) => setYearRange(event.target.value)}
                >
                  <option value="all">{yearAxis.allLabel}</option>
                  <option value="recent3">{t("yearRecent3")}</option>
                  <option value="pre2024">{t("yearPre2024")}</option>
                  {yearAxis.options.map((year) => (
                    <option key={year} value={year}>
                      {year}
                    </option>
                  ))}
                </Select>
              </label>
              <label className={styles.select}>
                <span>{t("labelDirection")}</span>
                <Select
                  size="sm"
                  variant="inline"
                  aria-label={t("directionAria")}
                  value={directionId}
                  onChange={(event) => setDirectionId(event.target.value)}
                >
                  <option value="">{t("allDirectionsOption")}</option>
                  {directions?.map((direction) => (
                    <option value={direction.id} key={direction.id}>
                      {localizeStarterDirection(direction, locale).name}
                    </option>
                  ))}
                </Select>
              </label>
              <div className="tabs" role="group" aria-label={t("venueTypeAria")}>
                {(Object.keys(venueTypes) as InsightsVenueType[]).map((key) => (
                  <button
                    type="button"
                    key={key}
                    aria-pressed={key === venueType}
                    onClick={() => setVenueType(key)}
                  >
                    {venueTypes[key]}
                  </button>
                ))}
              </div>
              {isValidating && data && (
                <span className={styles.updatingBadge} role="status">
                  {t("updatingStatus")}
                </span>
              )}
            </div>
            <Overview summary={data?.summary} />
            {view === "scholars" && (
              <div className={styles.filters}>
                <div
                  className="tabs"
                  role="group"
                  aria-label={t("scholarScopeAria")}
                >
                  {(Object.keys(scopes) as InsightsScholarScope[]).map(
                    (key) => (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={key === scholarScope}
                        onClick={() => setScholarScope(key)}
                      >
                        {scopes[key]}
                      </button>
                    ),
                  )}
                </div>
                <label className={styles.search}>
                  <Search size={15} aria-hidden="true" />
                  <input
                    type="search"
                    aria-label={t("searchInsightsAria")}
                    placeholder={t("searchInsightsPlaceholder")}
                    value={query}
                    maxLength={512}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                </label>
              </div>
            )}
            {error ? (
              <LoadError retry={() => void mutate()} />
            ) : !data ? (
              <Loading />
            ) : view === "venues" ? (
              <>
                <VenueRanking
                  venues={data.venues}
                  years={knownYears.length > 0 ? knownYears : data.years}
                  select={(venue) => setSelected(venue.venueId)}
                />
                <VenueMatrix
                  matrix={data.venueYearMatrix}
                  directionId={directionId || undefined}
                />
              </>
            ) : (
              <>
                <ScholarMatrix
                  matrix={data.scholarVenueMatrix}
                  scholars={data.scholars}
                  select={(scholar) => setSelected(scholar.id)}
                />
                <ScholarRanking
                  scholars={data.scholars}
                  select={(scholar) => setSelected(scholar.id)}
                />
              </>
            )}
            {selectedVenue && data && (
              <VenueDetail
                venue={selectedVenue}
                years={data.years}
                close={() => setSelected(undefined)}
              />
            )}
            {selectedScholar && data && (
              <ScholarDetail
                scholar={selectedScholar}
                years={data.years}
                close={() => setSelected(undefined)}
                onFollow={async (id) => {
                  await mutate();
                  setSelected((current) =>
                    current === selectedScholar.id ? id : current,
                  );
                  window.dispatchEvent(new Event("folio:scholars-updated"));
                }}
              />
            )}
          </div>
        </div>
      )}
    </>
  );
}
