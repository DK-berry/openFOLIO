import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp } from "lucide-react";
import type { Insights } from "@/server/analytics/insights";
import { formatVenueTierLabel } from "@/shared/venue-badge";
import { useT } from "@/i18n/client/use-t";
import styles from "./insights.module.css";

export type VenueStats = Insights["venues"][number];
export type ScholarStats = Insights["scholars"][number];
const number = new Intl.NumberFormat("en-US");
export const formatCount = (value: number) => number.format(value);

export function resolveRecentYears(years?: number[]): number[] {
  const latest =
    years && years.length > 0
      ? Math.max(...years)
      : new Date().getFullYear();
  return [latest - 2, latest - 1, latest];
}

export function backfillHref(
  venue: string,
  year?: number,
  directionId?: string,
) {
  const query = new URLSearchParams();
  if (year !== undefined) query.set("year", String(year));
  query.set("venue", venue);
  if (directionId) query.set("direction", directionId);
  return `/backfill?${query}`;
}

export function isHeatCellInteractive(count: number): boolean {
  return count > 0;
}

function MatrixScrollFrame({ children }: { children: ReactNode }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const initialAlignedRef = useRef(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const sync = () => {
      if (!initialAlignedRef.current && el.scrollWidth > el.clientWidth) {
        initialAlignedRef.current = true;
        el.scrollLeft = el.scrollWidth;
      }
      const remaining = el.scrollWidth - el.clientWidth - el.scrollLeft;
      setCanScrollRight(remaining > 4);
    };
    sync();
    el.addEventListener("scroll", sync, { passive: true });
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(sync);
      observer.observe(el);
      if (el.firstElementChild) observer.observe(el.firstElementChild);
    }
    window.addEventListener("resize", sync);
    return () => {
      el.removeEventListener("scroll", sync);
      window.removeEventListener("resize", sync);
      observer?.disconnect();
    };
  }, []);

  return (
    <div
      className={styles.matrixScrollWrap}
      data-matrix-scroll-wrap="true"
      data-can-scroll-right={canScrollRight ? "true" : "false"}
    >
      <div ref={scrollRef} className={styles.matrixScroll}>
        {children}
      </div>
      <span
        className={styles.matrixScrollFadeRight}
        aria-hidden="true"
        data-matrix-fade-right="true"
      />
    </div>
  );
}

function SortHeading<T extends string>({
  column,
  label,
  sort,
  change,
}: {
  column: T;
  label: string;
  sort: { column: T; ascending: boolean };
  change: (column: T) => void;
}) {
  const active = sort.column === column;
  const Icon = sort.ascending ? ArrowUp : ArrowDown;
  return (
    <div
      role="columnheader"
      aria-sort={
        active ? (sort.ascending ? "ascending" : "descending") : "none"
      }
    >
      <button type="button" onClick={() => change(column)}>
        {label}
        {active && <Icon size={13} aria-hidden="true" />}
      </button>
    </div>
  );
}

function useSort<T extends string>(initial: T, nameColumn?: T) {
  const [sort, setSort] = useState({ column: initial, ascending: false });
  return {
    sort,
    change: (column: T) =>
      setSort((previous) => ({
        column,
        ascending:
          previous.column === column
            ? !previous.ascending
            : column === nameColumn,
      })),
  };
}

export function DistributionBar({
  count,
  max,
}: {
  count: number;
  max: number;
}) {
  return (
    <span className={styles.distribution}>
      <span>{formatCount(count)}</span>
      <span className={styles.track} aria-hidden="true">
        <span style={{ width: `${max ? (count / max) * 100 : 0}%` }} />
      </span>
    </span>
  );
}

export function VenueRanking({
  venues,
  years,
  select,
}: {
  venues: VenueStats[];
  years: number[];
  select: (venue: VenueStats) => void;
}) {
  const t = useT("scholars");
  const recentYears = resolveRecentYears(years);
  const latestYear = recentYears[recentYears.length - 1]!;
  const { sort, change } = useSort<"total" | "name" | "year">("total", "name");
  const rows = venues.toSorted((a, b) => {
    const byName = a.abbr.localeCompare(b.abbr);
    const difference =
      sort.column === "name"
        ? byName
        : sort.column === "year"
          ? (a.byYear[latestYear] ?? 0) - (b.byYear[latestYear] ?? 0)
          : a.totalCount - b.totalCount;
    return difference * (sort.ascending ? 1 : -1) || byName;
  });
  const max = venues[0]?.totalCount ?? 0;
  const trendMax = Math.max(
    1,
    ...venues.flatMap((venue) =>
      recentYears.map((year) => venue.byYear[year] ?? 0),
    ),
  );
  return (
    <section className={styles.panel} aria-labelledby="venue-ranking-title">
      <h2 id="venue-ranking-title">{t("venueRankingTitle")}</h2>
      <div className={styles.tableScroll}>
        <div
          role="table"
          aria-labelledby="venue-ranking-title"
          className={styles.venueRanking}
        >
          <div role="row" className={styles.headingRow}>
            <span role="columnheader">{t("colRank")}</span>
            <SortHeading
              column="name"
              label={t("colVenue")}
              sort={sort}
              change={change}
            />
            <span role="columnheader">{t("colType")}</span>
            <SortHeading
              column="total"
              label={t("colTotalPapers")}
              sort={sort}
              change={change}
            />
            <SortHeading
              column="year"
              label={t("colYearPapers", { year: String(latestYear) })}
              sort={sort}
              change={change}
            />
            <span role="columnheader">{t("colTopScholars")}</span>
          </div>
          {rows.map((venue, index) => {
            const trend = recentYears.map((year) => venue.byYear[year] ?? 0);
            const tierLabel = formatVenueTierLabel(venue.tier, venue.abbr);
            return (
              <div
                role="row"
                tabIndex={0}
                className={styles.dataRow}
                key={venue.venueId}
                onClick={() => select(venue)}
                onKeyDown={(event) => {
                  if (event.target !== event.currentTarget) return;
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    select(venue);
                  }
                }}
              >
                <span role="cell" className={styles.muted}>
                  {index + 1}
                </span>
                <div role="cell" className={styles.venueName}>
                  <button
                    className={styles.rowAction}
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      select(venue);
                    }}
                    title={venue.fullName}
                  >
                    {venue.abbr}
                  </button>
                  {tierLabel && (
                    <span className={styles.tier}>{tierLabel}</span>
                  )}
                </div>
                <span role="cell" className={styles.muted}>
                  {venue.type === "conference"
                    ? t("venueTypeConference")
                    : t("venueTypeJournal")}
                </span>
                <span role="cell">
                  <DistributionBar count={venue.totalCount} max={max} />
                </span>
                <span role="cell" className={styles.trendCell}>
                  <span>{formatCount(trend[2]!)}</span>
                  <span
                    className={styles.sparkline}
                    role="img"
                    aria-label={recentYears
                      .map((year, i) =>
                        t("yearPaperCount", { year: String(year), count: trend[i]! }),
                      )
                      .join(", ")}
                  >
                    {trend.map((count, i) => (
                      <span
                        key={recentYears[i]}
                        style={{
                          height: count
                            ? Math.max(3, (count / trendMax) * 24)
                            : 2,
                        }}
                        title={t("yearDotCount", {
                          year: String(recentYears[i]!),
                          count,
                        })}
                      />
                    ))}
                  </span>
                </span>
                <span
                  role="cell"
                  className={styles.truncate}
                  title={venue.topScholars
                    .map((s) => `${s.name} ${s.count}`)
                    .join(" · ")}
                >
                  {venue.topScholars
                    .slice(0, 2)
                    .map((s) => `${s.name} ${s.count}`)
                    .join(" · ") || "—"}
                </span>
              </div>
            );
          })}
        </div>
      </div>
      {!rows.length && <p className={styles.empty}>{t("emptyVenuePapers")}</p>}
    </section>
  );
}

function ScholarName({
  scholar,
  select,
}: {
  scholar: ScholarStats;
  select: (scholar: ScholarStats) => void;
}) {
  return (
    <div className={styles.person}>
      <button
        type="button"
        className={styles.rowAction}
        onClick={(event) => {
          event.stopPropagation();
          select(scholar);
        }}
        title={scholar.name}
      >
        {scholar.name}
      </button>
      {scholar.affiliation && (
        <span className={styles.truncate} title={scholar.affiliation}>
          {scholar.affiliation}
        </span>
      )}
    </div>
  );
}

export function ScholarRanking({
  scholars,
  select,
}: {
  scholars: ScholarStats[];
  select: (scholar: ScholarStats) => void;
}) {
  const t = useT("scholars");
  const { sort, change } = useSort<
    "totalCount" | "firstAuthorCount" | "lastAuthorCount" | "venueCount"
  >("totalCount");
  const rows = scholars.toSorted(
    (a, b) =>
      (a[sort.column] - b[sort.column]) * (sort.ascending ? 1 : -1) ||
      a.name.localeCompare(b.name),
  );
  return (
    <section className={styles.panel} aria-labelledby="scholar-ranking-title">
      <h2 id="scholar-ranking-title">{t("scholarRankingTitle")}</h2>
      <div className={styles.tableScroll}>
        <div
          role="table"
          aria-labelledby="scholar-ranking-title"
          className={styles.scholarRanking}
        >
          <div role="row" className={styles.headingRow}>
            <span role="columnheader">{t("colScholarInstitution")}</span>
            <SortHeading
              column="totalCount"
              label={t("colTotal")}
              sort={sort}
              change={change}
            />
            <SortHeading
              column="firstAuthorCount"
              label={t("colFirstAuthor")}
              sort={sort}
              change={change}
            />
            <SortHeading
              column="lastAuthorCount"
              label={t("colLastAuthor")}
              sort={sort}
              change={change}
            />
            <SortHeading
              column="venueCount"
              label={t("colVenuesCovered")}
              sort={sort}
              change={change}
            />
            <span role="columnheader">{t("colMainVenues")}</span>
          </div>
          {rows.map((scholar) => {
            const top = scholar.byVenue
              .slice(0, 3)
              .map((venue) => `${venue.venueAbbr} ${venue.count}`)
              .join(" · ");
            return (
              <div
                role="row"
                tabIndex={0}
                className={styles.dataRow}
                key={scholar.id}
                onClick={() => select(scholar)}
                onKeyDown={(event) => {
                  if (event.target !== event.currentTarget) return;
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    select(scholar);
                  }
                }}
              >
                <div role="cell">
                  <ScholarName scholar={scholar} select={select} />
                </div>
                <strong role="cell">{formatCount(scholar.totalCount)}</strong>
                <span role="cell">{formatCount(scholar.firstAuthorCount)}</span>
                <span role="cell">{formatCount(scholar.lastAuthorCount)}</span>
                <span role="cell">{formatCount(scholar.venueCount)}</span>
                <span role="cell" className={styles.truncate} title={top}>
                  {top || "—"}
                </span>
              </div>
            );
          })}
        </div>
      </div>
      {!rows.length && <p className={styles.empty}>{t("emptyScholars")}</p>}
    </section>
  );
}

const heatStep = (count: number, max: number) =>
  count ? Math.ceil((count / max) * 5) : 0;
const matrixStyle = (columns: number) =>
  ({
    "--column-count": columns,
    "--matrix-columns": columns
      ? `var(--matrix-label) repeat(${columns}, var(--matrix-cell))`
      : "var(--matrix-label)",
  }) as CSSProperties;

function MatrixLegend() {
  const t = useT("scholars");
  return (
    <div className={styles.legend} aria-label={t("legendAria")}>
      <span>{t("legendLow")}</span>
      {[1, 2, 3, 4, 5].map((level) => (
        <i key={level} data-heat={level} aria-hidden="true" />
      ))}
      <span>{t("legendHigh")}</span>
    </div>
  );
}

export function VenueMatrix({
  matrix,
  directionId,
}: {
  matrix: Insights["venueYearMatrix"];
  directionId?: string;
}) {
  const t = useT("scholars");
  const max = Math.max(1, ...matrix.rows.flatMap((row) => row.counts));
  return (
    <section className={styles.panel} aria-labelledby="venue-matrix-title">
      <div className={styles.panelHeader}>
        <h2 id="venue-matrix-title">{t("venueMatrixTitle")}</h2>
        <MatrixLegend />
      </div>
      {matrix.rows.length ? (
        <MatrixScrollFrame>
          <div
            role="table"
            aria-labelledby="venue-matrix-title"
            className={styles.venueMatrix}
            style={matrixStyle(matrix.years.length)}
          >
            <div className={styles.matrixRow} role="row">
              <span className={styles.matrixLabel} role="columnheader">
                {t("colVenue")}
              </span>
              {matrix.years.map((year) => (
                <span
                  className={styles.matrixColumn}
                  role="columnheader"
                  key={year}
                >
                  {year}
                </span>
              ))}
            </div>
            {matrix.rows.map((row) => (
              <div className={styles.matrixRow} role="row" key={row.venueId}>
                <span className={styles.matrixLabel} role="rowheader">
                  {row.abbr}
                </span>
                {row.counts.map((count, index) => {
                  const year = matrix.years[index]!;
                  const label = t("venueYearCellAria", {
                    abbr: row.abbr,
                    year: String(year),
                    count,
                  });
                  return (
                    <span role="cell" key={year}>
                      {isHeatCellInteractive(count) ? (
                        <Link
                          className={styles.heat}
                          data-heat={heatStep(count, max)}
                          href={backfillHref(row.venueId, year, directionId)}
                          prefetch={false}
                          title={label}
                          aria-label={label}
                        >
                          {formatCount(count)}
                        </Link>
                      ) : (
                        <span
                          className={styles.heat}
                          data-heat={0}
                          title={label}
                          aria-label={label}
                        >
                          <span className={styles.heatEmptyDot}>·</span>
                        </span>
                      )}
                    </span>
                  );
                })}
              </div>
            ))}
          </div>
        </MatrixScrollFrame>
      ) : (
        <p className={styles.empty}>{t("emptyVenuePapers")}</p>
      )}
    </section>
  );
}

export function ScholarMatrix({
  matrix,
  scholars,
  select,
}: {
  matrix: Insights["scholarVenueMatrix"];
  scholars: ScholarStats[];
  select: (scholar: ScholarStats) => void;
}) {
  const t = useT("scholars");
  const byId = new Map(scholars.map((scholar) => [scholar.id, scholar]));
  const max = matrix.rows.reduce(
    (value, row) => Math.max(value, ...row.counts),
    1,
  );
  return (
    <section className={styles.panel} aria-labelledby="scholar-matrix-title">
      <div className={styles.panelHeader}>
        <div className={styles.panelHeadingGroup}>
          <h2 id="scholar-matrix-title">{t("scholarMatrixTitle")}</h2>
          <span className={styles.panelCaption}>
            {t("scholarMatrixCaption")}
          </span>
        </div>
        <MatrixLegend />
      </div>
      {matrix.rows.length ? (
        <MatrixScrollFrame>
          <div
            role="table"
            aria-labelledby="scholar-matrix-title"
            className={styles.scholarMatrix}
            style={matrixStyle(matrix.venues.length)}
          >
            <div className={styles.matrixRow} role="row">
              <span className={styles.matrixLabel} role="columnheader">
                {t("colScholarInstitution")}
              </span>
              {matrix.venues.map((venue) => (
                <span
                  className={styles.matrixColumn}
                  role="columnheader"
                  key={venue.venueId}
                  title={venue.fullName}
                >
                  {venue.abbr}
                </span>
              ))}
            </div>
            {matrix.rows.map((row) => {
              const scholar = byId.get(row.scholarId)!;
              return (
                <div
                  className={styles.matrixRow}
                  role="row"
                  tabIndex={0}
                  key={row.scholarId}
                  onClick={() => select(scholar)}
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) return;
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      select(scholar);
                    }
                  }}
                >
                  <div className={styles.matrixLabel} role="rowheader">
                    <ScholarName scholar={scholar} select={select} />
                  </div>
                  {row.counts.map((count, index) => {
                    const venue = matrix.venues[index]!;
                    const label = t("scholarVenueCellAria", {
                      name: scholar.name,
                      abbr: venue.abbr,
                      count,
                    });
                    return (
                      <span role="cell" key={venue.venueId} aria-label={label}>
                        <span
                          className={styles.heat}
                          data-heat={heatStep(count, max)}
                          title={label}
                        >
                          {count ? (
                            formatCount(count)
                          ) : (
                            <span className={styles.heatEmptyDot}>·</span>
                          )}
                        </span>
                      </span>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </MatrixScrollFrame>
      ) : (
        <p className={styles.empty}>{t("emptyScholars")}</p>
      )}
    </section>
  );
}
