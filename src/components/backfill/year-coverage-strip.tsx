"use client";

import { Archive, Sparkles } from "lucide-react";
import { listYears } from "@/shared/backfill-range";
import { useT } from "@/i18n/client/use-t";
import styles from "./backfill.module.css";

export type YearCoverageItem = {
  year: number;
  status: "complete" | "partial" | "failed" | "unavailable" | "pending";
  paperCount: number;
  coveredVenues: number;
  totalVenues: number;
  unavailableVenues?: number;
  totalScanned?: number;
  matchedCount?: number;
  lastError?: string | null;
};

export function YearCoverageStrip({
  minYear,
  maxYear,
  coverage,
  yearHistogram,
  selectedFrom,
  selectedTo,
  isAllOrClassic,
  venueLabel,
  isSyncingBackfill,
  onSelectYear,
  onBackfillRange,
  onBackfillMissing,
}: {
  minYear: number;
  maxYear: number;
  coverage?: YearCoverageItem[];
  yearHistogram?: Record<string, number>;
  selectedFrom: number;
  selectedTo: number;
  isAllOrClassic: boolean;
  venueLabel?: string;
  isSyncingBackfill: boolean;
  onSelectYear: (year: number) => void;
  onBackfillRange: (fromYear: number, toYear: number) => void;
  onBackfillMissing: (fromYear: number, toYear: number) => void;
}) {
  const t = useT("backfill");
  const statusLabels: Record<YearCoverageItem["status"], string> = {
    complete: t("statusComplete"),
    partial: t("statusPartial"),
    failed: t("statusFailed"),
    unavailable: t("statusUnavailable"),
    pending: t("statusPending"),
  };

  const byYear = new Map((coverage ?? []).map((entry) => [entry.year, entry]));
  const years = listYears(minYear, maxYear);

  const items: YearCoverageItem[] = years.map((yr) => {
    const existing = byYear.get(yr);
    if (existing) return existing;
    const histCount = yearHistogram?.[String(yr)] ?? 0;
    return {
      year: yr,
      status: histCount > 0 ? "partial" : "pending",
      paperCount: histCount,
      coveredVenues: 0,
      totalVenues: 0,
    };
  });

  const missingInRange = items.filter(
    (item) =>
      item.year >= selectedFrom &&
      item.year <= selectedTo &&
      (item.status === "pending" ||
        item.status === "partial" ||
        item.status === "failed"),
  ).length;

  const rangeText =
    selectedFrom === selectedTo
      ? t("singleYearRange", { year: String(selectedFrom) })
      : `${selectedFrom}–${selectedTo}`;

  return (
    <div
      className={styles.coverageStrip}
      role="region"
      aria-label={t("coverageStripAria", { min: String(minYear), max: String(maxYear) })}
      data-year-coverage-strip="true"
    >
      <div className={styles.coverageHeader}>
        <div className={styles.coverageMeta}>
          <span className={styles.coverageTitle}>
            {t("coverageMatrixTitle", { min: String(minYear), max: String(maxYear) })}
            {venueLabel ? ` · ${venueLabel}` : ""}
          </span>
          <div
            className={styles.coverageLegend}
            aria-label={t("coverageLegendAria")}
          >
            <span className={styles.legendItem}>
              <span className={styles.legendSwatch} data-status="complete" />
              {t("statusComplete")}
            </span>
            <span className={styles.legendItem}>
              <span className={styles.legendSwatch} data-status="partial" />
              {t("statusPartial")}
            </span>
            <span className={styles.legendItem}>
              <span className={styles.legendSwatch} data-status="pending" />
              {t("statusPending")}
            </span>
            <span className={styles.legendItem}>
              <span className={styles.legendSwatch} data-status="failed" />
              {t("statusFailed")}
            </span>
            <span className={styles.legendItem}>
              <span className={styles.legendSwatch} data-status="unavailable" />
              {t("legendUnavailable")}
            </span>
          </div>
        </div>

        <div className={styles.coverageActions}>
          <button
            type="button"
            className="secondary"
            disabled={isSyncingBackfill}
            data-backfill-range-btn="true"
            onClick={() => onBackfillRange(selectedFrom, selectedTo)}
          >
            <Archive size={13} aria-hidden="true" />
            {t("backfillRangeBtn", { range: rangeText })}
          </button>
          <button
            type="button"
            className="primary"
            disabled={isSyncingBackfill || missingInRange === 0}
            data-backfill-missing-btn="true"
            onClick={() => onBackfillMissing(selectedFrom, selectedTo)}
          >
            <Sparkles size={13} aria-hidden="true" />
            {t("backfillMissingBtn")}
            {missingInRange > 0 ? ` (${missingInRange})` : ""}
          </button>
        </div>
      </div>

      <div className={styles.coverageGrid} data-year-coverage-grid="true">
        {items.map((item) => {
          const inSelectedRange =
            !isAllOrClassic &&
            item.year >= selectedFrom &&
            item.year <= selectedTo;
          const isExactSingle =
            !isAllOrClassic &&
            selectedFrom === item.year &&
            selectedTo === item.year;
          const venueDetail =
            item.totalVenues > 0
              ? t("tileVenueDetail", {
                  covered: item.coveredVenues,
                  total: item.totalVenues,
                })
              : "";
          const tooltip = t("tileTooltip", {
            year: String(item.year),
            status: statusLabels[item.status],
            venueDetail,
            count: item.paperCount,
          });

          return (
            <button
              key={item.year}
              type="button"
              className={styles.coverageTile}
              data-status={item.status}
              data-in-range={inSelectedRange ? "true" : "false"}
              data-selected={isExactSingle ? "true" : "false"}
              data-coverage-year={item.year}
              title={tooltip}
              aria-label={tooltip}
              aria-pressed={isExactSingle}
              onClick={() => onSelectYear(item.year)}
            >
              <span className={styles.coverageTileYear}>{item.year}</span>
              <span className={styles.coverageTileCount}>
                {item.paperCount > 0
                  ? t("tilePaperCount", { count: item.paperCount })
                  : "—"}
              </span>
              <span
                className={styles.coverageTileBar}
                data-status={item.status}
                aria-hidden="true"
              />
            </button>
          );
        })}
      </div>
    </div>
  );
}
