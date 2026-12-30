"use client";

import { CalendarRange, ChevronDown, ChevronUp } from "lucide-react";
import {
  listYears,
  maxYear as getCurrentMaxYear,
  minYear as DEFAULT_MIN_YEAR,
} from "@/shared/backfill-range";
import { useT } from "@/i18n/client/use-t";
import { Select } from "../ui/select";
import styles from "./backfill.module.css";

export type YearFilter = string;

export function parseYearFilter(
  raw: string | null,
  minY = DEFAULT_MIN_YEAR,
  maxY = getCurrentMaxYear(),
): YearFilter | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed === "classic" || trimmed === "all") return trimmed;
  if (!/^\d{4}(?:-\d{4})?$/.test(trimmed)) return null;
  const [a, b = a] = trimmed.split("-").map(Number);
  if (!Number.isInteger(a) || !Number.isInteger(b)) return null;
  if (a < minY || b > maxY || a > b) return null;
  if (a === minY && b === maxY) return "all";
  return a === b ? String(a) : `${a}-${b}`;
}

export function resolveRangeBounds(
  filter: YearFilter,
  minY = DEFAULT_MIN_YEAR,
  maxY = getCurrentMaxYear(),
): [number, number] {
  if (/^\d{4}$/.test(filter)) {
    const y = Number(filter);
    return [y, y];
  }
  if (/^\d{4}-\d{4}$/.test(filter)) {
    const [a, b] = filter.split("-").map(Number);
    if (a && b && a <= b) return [a, b];
  }
  return [minY, maxY];
}

export function formatRangeFilter(
  fromYear: number,
  toYear: number,
  minY = DEFAULT_MIN_YEAR,
  maxY = getCurrentMaxYear(),
): YearFilter {
  const clampedFrom = Math.max(minY, Math.min(maxY, fromYear));
  const clampedTo = Math.max(clampedFrom, Math.min(maxY, toYear));
  if (clampedFrom === minY && clampedTo === maxY) return "all";
  if (clampedFrom === clampedTo) return String(clampedFrom);
  return `${clampedFrom}-${clampedTo}`;
}

export function computeApiYear(filter: YearFilter): string | undefined {
  return filter === "classic" || /^\d{4}$/.test(filter) ? filter : undefined;
}

export function computeYearRange(
  filter: YearFilter,
): [number, number] | undefined {
  if (!/^\d{4}-\d{4}$/.test(filter)) return undefined;
  const [a, b] = filter.split("-").map(Number);
  return a && b && a <= b ? [a, b] : undefined;
}

export function YearRangePicker({
  value,
  minYear = DEFAULT_MIN_YEAR,
  maxYear,
  onChange,
  coverageExpanded,
  onToggleCoverage,
  coveredYearsCount,
  totalYearsCount,
}: {
  value: YearFilter;
  minYear?: number;
  maxYear: number;
  onChange: (next: YearFilter) => void;
  coverageExpanded: boolean;
  onToggleCoverage?: () => void;
  coveredYearsCount: number;
  totalYearsCount: number;
}) {
  const t = useT("backfill");
  const yearsDesc = listYears(minYear, maxYear).reverse();
  const [selectedFrom, selectedTo] = resolveRangeBounds(
    value,
    minYear,
    maxYear,
  );
  const recentFiveStart = Math.max(minYear, maxYear - 4);
  const recentFiveFilter = `${recentFiveStart}-${maxYear}`;

  const quickChips: ReadonlyArray<{ key: string; label: string }> = [
    { key: "all", label: t("quickAll") },
    { key: String(maxYear), label: String(maxYear) },
    {
      key: String(Math.max(minYear, maxYear - 1)),
      label: String(Math.max(minYear, maxYear - 1)),
    },
    {
      key: String(Math.max(minYear, maxYear - 2)),
      label: String(Math.max(minYear, maxYear - 2)),
    },
    { key: recentFiveFilter, label: t("quickRecent5") },
    { key: "classic", label: t("quickClassic") },
  ];

  const isCustomRangeActive =
    value !== "all" &&
    value !== "classic" &&
    !quickChips.some((chip) => chip.key === value);

  function handleFromChange(raw: string) {
    const nextFrom = Number(raw);
    if (!Number.isInteger(nextFrom)) return;
    const baseTo = value === "all" || value === "classic" ? maxYear : selectedTo;
    const nextTo = Math.max(nextFrom, baseTo);
    onChange(formatRangeFilter(nextFrom, nextTo, minYear, maxYear));
  }

  function handleToChange(raw: string) {
    const nextTo = Number(raw);
    if (!Number.isInteger(nextTo)) return;
    const baseFrom =
      value === "all" || value === "classic" ? minYear : selectedFrom;
    const nextFrom = Math.min(baseFrom, nextTo);
    onChange(formatRangeFilter(nextFrom, nextTo, minYear, maxYear));
  }

  return (
    <div className={styles.yearControls} data-year-range-controls="true">
      <div
        className={styles.yearTabs}
        role="group"
        aria-label={t("quickChipsAria")}
        data-year-quick-chips="true"
      >
        {quickChips.map((chip) => (
          <button
            key={chip.key}
            type="button"
            className={styles.yearTab}
            aria-pressed={value === chip.key}
            data-year-chip={chip.key}
            onClick={() => onChange(chip.key)}
          >
            {chip.label}
          </button>
        ))}
      </div>

      <div
        className={styles.rangePill}
        data-active={
          isCustomRangeActive || /^\d{4}-\d{4}$/.test(value) ? "true" : "false"
        }
        data-year-range-picker="true"
      >
        <CalendarRange
          size={13}
          className={styles.rangeIcon}
          aria-hidden="true"
        />
        <Select
          size="sm"
          variant="inline"
          aria-label={t("startYearAria")}
          data-year-from-select="true"
          selectClassName={styles.rangeSelect}
          value={String(selectedFrom)}
          onChange={(e) => handleFromChange(e.target.value)}
        >
          {yearsDesc.map((y) => (
            <option key={`from-${y}`} value={String(y)}>
              {y}
            </option>
          ))}
        </Select>
        <span className={styles.rangeDash} aria-hidden="true">
          –
        </span>
        <Select
          size="sm"
          variant="inline"
          aria-label={t("endYearAria")}
          data-year-to-select="true"
          selectClassName={styles.rangeSelect}
          value={String(selectedTo)}
          onChange={(e) => handleToChange(e.target.value)}
        >
          {yearsDesc.map((y) => (
            <option key={`to-${y}`} value={String(y)}>
              {y}
            </option>
          ))}
        </Select>
      </div>

      {onToggleCoverage ? (
        <button
          type="button"
          className={styles.coverageToggle}
          aria-expanded={coverageExpanded}
          data-coverage-toggle="true"
          onClick={onToggleCoverage}
        >
          <span>{t("coverageOverviewBtn")}</span>
          <span className={styles.coverageRatio}>
            {coveredYearsCount}/{totalYearsCount}
          </span>
          {coverageExpanded ? (
            <ChevronUp size={13} aria-hidden="true" />
          ) : (
            <ChevronDown size={13} aria-hidden="true" />
          )}
        </button>
      ) : (
        <span className={styles.coverageRatio}>
          {t("coverageOverviewBtn")} {coveredYearsCount}/{totalYearsCount}
        </span>
      )}
    </div>
  );
}
