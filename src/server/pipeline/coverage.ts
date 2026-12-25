import { sources as adapters } from "../connectors/source-capabilities";
import { eq } from "drizzle-orm";
import {
  venueCoverage,
  venueCoverageLegacy,
  venueYearCoverage,
  venues,
} from "@/server/db/schema";
import type { Repository } from "@/server/db";
import { venueCoverageResponse } from "@/shared";
import { ARCH_ABSTRACT_EVIDENCE_VERSION } from "../connectors/abstract-index";
import { editionProceedingsProvider } from "../connectors/venue-scope";

export type CoverageStatus =
  "pending" | "complete" | "partial" | "failed" | "unavailable";

type CoverageFields = {
  status: CoverageStatus;
  yearsCovered: string;
  totalScanned: number;
  matchedCount: number;
  providerUsed: string | null;
  lastScannedAt: string | null;
  lastError: string | null;
  updatedAt: string;
};

export type VenueYearCoverageRow = typeof venueYearCoverage.$inferSelect;
export type VenueCoverageEvidence =
  typeof venueCoverage.$inferSelect | typeof venueCoverageLegacy.$inferSelect;

/** Parse the comma/range encoded years ledger (for example "2015-2026,2025"). */
export function parseYearsCovered(value: string) {
  const years = new Set<number>();
  for (const raw of value.split(",")) {
    const token = raw.trim();
    if (!token) continue;
    const single = /^(\d{4})$/.exec(token);
    if (single) {
      years.add(Number(single[1]));
      continue;
    }
    const range = /^(\d{4})\s*[-–]\s*(\d{4})$/.exec(token);
    if (!range) continue;
    const first = Number(range[1]);
    const last = Number(range[2]);
    const low = Math.min(first, last);
    const high = Math.max(first, last);
    if (high - low > 100) continue;
    for (let year = low; year <= high; year++) years.add(year);
  }
  return [...years].sort((a, b) => a - b);
}

/** Compact sorted years into the same readable range encoding as the ledger. */
export function formatYearsCovered(years: number[]) {
  const sorted = [...new Set(years)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let index = 0; index < sorted.length; ) {
    let end = index;
    while (end + 1 < sorted.length && sorted[end + 1] === sorted[end]! + 1) end++;
    parts.push(
      index === end ? String(sorted[index]) : `${sorted[index]}-${sorted[end]}`,
    );
    index = end + 1;
  }
  return parts.join(",");
}

function includesYear(yearsCovered: string, year: number) {
  return parseYearsCovered(yearsCovered).includes(year);
}

// Older versions inferred "unpublished" from empty pages and wrote
// complete/0. Reclassify on read without changing the user's stored ledger.
function auditCoverageFields(abbr: string, row: CoverageFields): CoverageFields {
  if (row.status === "complete" && row.totalScanned === 0)
    return {
      ...row,
      status: "failed",
      yearsCovered: "",
      lastError: "历史扫描为零，覆盖情况未知，请重新补档",
    };
  if (row.status === "complete" && row.lastError) return { ...row, status: "partial" };
  if (row.status === "complete") {
    const requiredProviders: Readonly<Record<string, readonly string[]>> = {
      // ARCH uses the official archive when available and the exact Archive
      // OpenAlex source index for editions whose official page is missing/403.
      [adapters.archiveKey]: ["archive", "openalex"],
      ACL: ["acl_anthology_scoped"],
      EMNLP: ["acl_anthology_scoped"],
      TACL: ["acl_anthology_scoped"],
      ...Object.fromEntries(
        adapters.compare.map((key) => [key, ["crossref_openalex"]]),
      ),
    };
    const includes2026 = includesYear(row.yearsCovered, 2026);
    const editionProvider = includes2026 ? editionProceedingsProvider(abbr) : undefined;
    const allowed = editionProvider ? [editionProvider] : requiredProviders[abbr];
    const usedProviders = (row.providerUsed ?? "")
      .split(" + ")
      .map((value) => value.trim())
      .filter(Boolean);
    if (
      abbr === "CSCW" ||
      editionProvider === "icdm_program" ||
      (allowed &&
        (!usedProviders.length ||
          usedProviders.some((provider) => !allowed.includes(provider))))
    )
      return {
        ...row,
        status: "partial",
        lastError: "历史扫描缺少来源覆盖证据，请重新补档",
      };
  }
  return row;
}

export function auditCoverage(abbr: string, row: VenueCoverageEvidence | null) {
  if (!row) return row;
  const audited = auditCoverageFields(abbr, row);
  if (abbr && abbr === adapters.archiveKey && audited.status === "complete")
    return {
      ...row,
      ...audited,
      status: "partial" as const,
      lastError: "旧版档案覆盖尚未按缺摘要补全规则复核，请重新补档",
    };
  return { ...row, ...audited };
}

export function auditYearCoverage(abbr: string, row: VenueYearCoverageRow) {
  const audited = auditCoverageFields(abbr, row);
  if (
    abbr === adapters.archiveKey &&
    audited.status === "complete" &&
    (row.evidenceVersion ?? 0) < ARCH_ABSTRACT_EVIDENCE_VERSION
  )
    return {
      ...row,
      ...audited,
      status: "partial" as const,
      lastError: "旧版档案覆盖尚未按缺摘要补全规则复核，请重新补档",
    };
  return { ...row, ...audited };
}

/** Convert a legacy ledger row with exactly one named year into annual evidence. */
export function legacyYearEvidence(
  abbr: string,
  row: VenueCoverageEvidence | null,
): VenueYearCoverageRow | null {
  if (!row) return null;
  const years = parseYearsCovered(row.yearsCovered);
  // Cross-year summaries are not proof for any individual year; unknown-year
  // rows must not be guessed into a year bucket.
  if (years.length !== 1) return null;
  const year = years[0]!;
  const audited = auditCoverageFields(abbr, row);
  return {
    venueId: row.venueId,
    year,
    status: audited.status,
    yearsCovered:
      audited.status === "failed" && !audited.yearsCovered ? "" : String(year),
    totalScanned: audited.totalScanned,
    matchedCount: audited.matchedCount,
    providerUsed: audited.providerUsed,
    lastScannedAt: audited.lastScannedAt,
    lastError: audited.lastError,
    evidenceVersion: 0,
    updatedAt: audited.updatedAt,
  };
}

export function isReusableYearCoverage(
  abbr: string,
  row: VenueYearCoverageRow | null | undefined,
) {
  if (!row) return false;
  const status = auditYearCoverage(abbr, row).status;
  return status === "complete" || status === "unavailable";
}

/**
 * Expand a legacy ledger only when it is proven single-year verified coverage.
 * Multi-year summaries are metadata, never per-year verification.
 */
export function verifiedLegacyYears(
  abbr: string,
  row: VenueCoverageEvidence | null,
): VenueYearCoverageRow[] {
  const evidence = legacyYearEvidence(abbr, row);
  if (!evidence) return [];
  const status = auditYearCoverage(abbr, evidence).status;
  return status === "complete" || status === "unavailable" ? [evidence] : [];
}

function legacyGap(
  abbr: string,
  base: CoverageFields,
  rows: VenueYearCoverageRow[],
  legacy: VenueCoverageEvidence | null,
): CoverageFields {
  if (!legacy) return base;
  const years = parseYearsCovered(legacy.yearsCovered);
  const audited = auditCoverageFields(abbr, legacy);
  const annualYears = new Set(rows.map((row) => row.year));
  const addNote = (status: CoverageStatus, note: string): CoverageFields => ({
    ...base,
    status,
    lastError: [note, base.lastError].filter(Boolean).join(" · ").slice(0, 500),
  });
  if (!years.length) {
    if (audited.status !== "partial" && audited.status !== "failed") return base;
    const detail = legacy.lastError ? `：${legacy.lastError}` : "";
    return addNote(
      base.status === "failed" ? "failed" : "partial",
      `旧台账年份未知（${audited.status}${detail}）`,
    );
  }
  const missing = years.filter((year) => !annualYears.has(year));
  if (!missing.length) return base;
  const detail = legacy.lastError ? `：${legacy.lastError}` : "";
  const note = `旧跨年台账（${legacy.yearsCovered}，${audited.status}${detail}）尚未逐年复核：${formatYearsCovered(missing)}`;
  const status: CoverageStatus =
    base.status === "partial" ||
    base.status === "complete" ||
    base.status === "unavailable"
      ? "partial"
      : base.status === "failed"
        ? "partial"
        : base.status;
  return addNote(status, note);
}

export function aggregateYearCoverage(
  abbr: string,
  rows: VenueYearCoverageRow[],
  legacy: VenueCoverageEvidence | null = null,
): CoverageFields {
  const audited = rows.map((row) => ({
    row,
    audited: auditYearCoverage(abbr, row),
  }));
  if (audited.length === 1) {
    const single = audited[0]!.audited;
    return legacyGap(
      abbr,
      {
        status: single.status,
        yearsCovered: single.yearsCovered,
        totalScanned: single.totalScanned,
        matchedCount: single.matchedCount,
        providerUsed: single.providerUsed,
        lastScannedAt: single.lastScannedAt,
        lastError: single.lastError,
        updatedAt: single.updatedAt,
      },
      rows,
      legacy,
    );
  }

  const statuses = audited.map((entry) => entry.audited.status);
  const blocking = statuses.filter(
    (status) => status !== "complete" && status !== "unavailable",
  );
  const hasComplete = statuses.includes("complete");
  let status: CoverageStatus;
  if (!blocking.length) status = hasComplete ? "complete" : "unavailable";
  else if (statuses.every((value) => value === "failed")) status = "failed";
  else status = "partial";

  const years = audited.flatMap(({ row, audited: current }) => {
    if (current.status === "failed" || current.status === "unavailable") return [];
    const parsed = parseYearsCovered(current.yearsCovered);
    if (parsed.length) return parsed;
    return current.status === "complete" ? [row.year] : [];
  });
  const providerRows = audited.filter(({ audited: row }) =>
    row.status === "complete" || row.status === "partial"
      ? true
      : !statuses.includes("complete") && !statuses.includes("partial"),
  );
  const providers = [
    ...new Set(
      providerRows
        .map(({ audited: row }) => row.providerUsed?.trim())
        .filter((value): value is string => !!value),
    ),
  ];
  const errors = [
    ...new Set(
      audited
        .map(({ audited: row }) => row.lastError?.trim())
        .filter((value): value is string => !!value),
    ),
  ];
  const scannedAt = audited
    .map(({ audited: row }) => row.lastScannedAt)
    .filter((value): value is string => !!value)
    .sort()
    .at(-1);
  const updatedAt = audited
    .map(({ audited: row }) => row.updatedAt)
    .filter((value): value is string => !!value)
    .sort()
    .at(-1);
  return legacyGap(
    abbr,
    {
      status,
      yearsCovered: formatYearsCovered(years),
      totalScanned: audited.reduce(
        (sum, { audited: row }) => sum + row.totalScanned,
        0,
      ),
      matchedCount: audited.reduce(
        (sum, { audited: row }) => sum + row.matchedCount,
        0,
      ),
      providerUsed: providers.length ? providers.join(" + ") : null,
      lastScannedAt: scannedAt ?? null,
      lastError: errors.length ? errors.join(" · ").slice(0, 500) : null,
      updatedAt: updatedAt ?? new Date().toISOString(),
    },
    rows,
    legacy,
  );
}

export function venueReport(repo: Repository) {
  const yearRowsByVenue = new Map<string, VenueYearCoverageRow[]>();
  for (const row of repo.db.select().from(venueYearCoverage).all()) {
    const list = yearRowsByVenue.get(row.venueId) ?? [];
    list.push(row);
    yearRowsByVenue.set(row.venueId, list);
  }
  const legacyByVenue = new Map(
    repo.db
      .select()
      .from(venueCoverageLegacy)
      .all()
      .map((row) => [row.venueId, row]),
  );
  const items = repo.db
    .select({ venue: venues, coverage: venueCoverage })
    .from(venues)
    .leftJoin(venueCoverage, eq(venues.id, venueCoverage.venueId))
    .orderBy(venues.kind, venues.abbr)
    .all()
    .map(({ venue, coverage: stored }) => {
      const annual = yearRowsByVenue.get(venue.id);
      const legacy = legacyByVenue.get(venue.id) ?? null;
      const coverage =
        annual && annual.length
          ? aggregateYearCoverage(venue.abbr, annual, legacy)
          : stored
            ? auditCoverage(venue.abbr, stored)
            : legacy
              ? auditCoverage(venue.abbr, legacy)
              : null;
      return {
        venueId: venue.id,
        venueAbbr: venue.abbr,
        venueName: venue.fullName,
        tier: venue.rankValue,
        enabled: venue.enabled,
        status: coverage?.status ?? "pending",
        yearsCovered: coverage?.yearsCovered ?? "",
        totalScanned: coverage?.totalScanned ?? 0,
        matchedCount: coverage?.matchedCount ?? 0,
        providerUsed: coverage?.providerUsed ?? null,
        lastScannedAt: coverage?.lastScannedAt ?? null,
        lastError: coverage?.lastError ?? null,
      };
    });
  const enabled = items.filter((i) => i.enabled);
  const coveredVenues = enabled.filter((i) => i.status === "complete").length;
  const unavailableVenues = enabled.filter((i) => i.status === "unavailable").length;
  return venueCoverageResponse.parse({
    items,
    summary: {
      totalAllVenues: items.length,
      totalVenues: enabled.length,
      coveredVenues,
      unavailableVenues,
      totalMatched: enabled.reduce((n, i) => n + i.matchedCount, 0),
      missingVenues: enabled.length - coveredVenues - unavailableVenues,
    },
  });
}
