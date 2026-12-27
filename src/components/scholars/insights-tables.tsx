import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp } from "lucide-react";
import type { Insights } from "@/server/analytics/insights";
import { formatVenueTierLabel } from "@/shared/venue-badge";
import styles from "./insights.module.css";

export type VenueStats = Insights["venues"][number];
export type ScholarStats = Insights["scholars"][number];
const number = new Intl.NumberFormat("zh-CN");
export const formatCount = (value: number) => number.format(value);

export function resolveRecentYears(years?: number[]): number[] {
  const latest =
    years && years.length > 0
      ? Math.max(...years)
      : new Date().getFullYear();
  return [latest - 2, latest - 1, latest];
}

export function backfillHref(venue: string, year?: number, directionId?: string) {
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
      <h2 id="venue-ranking-title">刊会发文排行</h2>
      <div className={styles.tableScroll}>
        <div
          role="table"
          aria-labelledby="venue-ranking-title"
          className={styles.venueRanking}
        >
          <div role="row" className={styles.headingRow}>
            <span role="columnheader">排名</span>
            <SortHeading
              column="name"
              label="刊会"
              sort={sort}
              change={change}
            />
            <span role="columnheader">类型</span>
            <SortHeading
              column="total"
              label="发文总量"
              sort={sort}
              change={change}
            />
            <SortHeading
              column="year"
              label={`${latestYear} 发文`}
              sort={sort}
              change={change}
            />
            <span role="columnheader">高产学者</span>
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
                  {venue.type === "conference" ? "会议" : "期刊"}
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
                      .map((year, i) => `${year} 年 ${trend[i]} 篇`)
                      .join("，")}
                  >
                    {trend.map((count, i) => (
                      <span
                        key={recentYears[i]}
                        style={{
                          height: count
                            ? Math.max(3, (count / trendMax) * 24)
                            : 2,
                        }}
                        title={`${recentYears[i]} · ${count} 篇`}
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
      {!rows.length && <p className={styles.empty}>当前筛选下暂无刊会发文</p>}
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
      <h2 id="scholar-ranking-title">学者发文排行</h2>
      <div className={styles.tableScroll}>
        <div
          role="table"
          aria-labelledby="scholar-ranking-title"
          className={styles.scholarRanking}
        >
          <div role="row" className={styles.headingRow}>
            <span role="columnheader">学者与机构</span>
            <SortHeading
              column="totalCount"
              label="总发文"
              sort={sort}
              change={change}
            />
            <SortHeading
              column="firstAuthorCount"
              label="一作"
              sort={sort}
              change={change}
            />
            <SortHeading
              column="lastAuthorCount"
              label="末作"
              sort={sort}
              change={change}
            />
            <SortHeading
              column="venueCount"
              label="覆盖刊会"
              sort={sort}
              change={change}
            />
            <span role="columnheader">主力刊会</span>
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
      {!rows.length && <p className={styles.empty}>当前筛选下暂无学者</p>}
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
  return (
    <div className={styles.legend} aria-label="蓝色越深，发文量越高">
      <span>少</span>
      {[1, 2, 3, 4, 5].map((level) => (
        <i key={level} data-heat={level} aria-hidden="true" />
      ))}
      <span>多</span>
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
  const max = Math.max(1, ...matrix.rows.flatMap((row) => row.counts));
  return (
    <section className={styles.panel} aria-labelledby="venue-matrix-title">
      <div className={styles.panelHeader}>
        <h2 id="venue-matrix-title">刊会 × 年份</h2>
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
                刊会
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
                  const label = `${row.abbr} · ${year}：${count} 篇`;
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
        <p className={styles.empty}>当前筛选下暂无刊会发文</p>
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
  const byId = new Map(scholars.map((scholar) => [scholar.id, scholar]));
  const max = matrix.rows.reduce(
    (value, row) => Math.max(value, ...row.counts),
    1,
  );
  return (
    <section className={styles.panel} aria-labelledby="scholar-matrix-title">
      <div className={styles.panelHeader}>
        <div className={styles.panelHeadingGroup}>
          <h2 id="scholar-matrix-title">学者 × 刊会</h2>
          <span className={styles.panelCaption}>
            仅展示前 12 刊会 · 前 15 学者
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
                学者与机构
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
                    const label = `${scholar.name} · ${venue.abbr}：${count} 篇`;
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
        <p className={styles.empty}>当前筛选下暂无学者</p>
      )}
    </section>
  );
}
