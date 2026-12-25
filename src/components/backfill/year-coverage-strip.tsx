"use client";

import { Archive, Sparkles } from "lucide-react";
import { listYears } from "@/shared/backfill-range";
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

const STATUS_LABELS: Record<YearCoverageItem["status"], string> = {
  complete: "已完备",
  partial: "部分覆盖",
  failed: "存在失败",
  unavailable: "暂无索引",
  pending: "待补档",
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
      ? `${selectedFrom} 年`
      : `${selectedFrom}–${selectedTo}`;

  return (
    <div
      className={styles.coverageStrip}
      role="region"
      aria-label={`${minYear}–${maxYear} 逐年补档覆盖率`}
      data-year-coverage-strip="true"
    >
      <div className={styles.coverageHeader}>
        <div className={styles.coverageMeta}>
          <span className={styles.coverageTitle}>
            {minYear}–{maxYear} 逐年覆盖矩阵
            {venueLabel ? ` · ${venueLabel}` : ""}
          </span>
          <div className={styles.coverageLegend} aria-label="覆盖状态图例">
            <span className={styles.legendItem}>
              <span className={styles.legendSwatch} data-status="complete" />
              已完备
            </span>
            <span className={styles.legendItem}>
              <span className={styles.legendSwatch} data-status="partial" />
              部分覆盖
            </span>
            <span className={styles.legendItem}>
              <span className={styles.legendSwatch} data-status="pending" />
              待补档
            </span>
            <span className={styles.legendItem}>
              <span className={styles.legendSwatch} data-status="failed" />
              存在失败
            </span>
            <span className={styles.legendItem}>
              <span className={styles.legendSwatch} data-status="unavailable" />
              未创刊/无索引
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
            补档 {rangeText}
          </button>
          <button
            type="button"
            className="primary"
            disabled={isSyncingBackfill || missingInRange === 0}
            data-backfill-missing-btn="true"
            onClick={() => onBackfillMissing(selectedFrom, selectedTo)}
          >
            <Sparkles size={13} aria-hidden="true" />
            仅补齐缺口年份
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
              ? ` · 已覆盖 ${item.coveredVenues}/${item.totalVenues} 刊`
              : "";
          const tooltip = `${item.year} 年 · ${STATUS_LABELS[item.status]}${venueDetail} · 命中 ${item.paperCount} 篇（点击筛选本年）`;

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
                {item.paperCount > 0 ? `${item.paperCount} 篇` : "—"}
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
