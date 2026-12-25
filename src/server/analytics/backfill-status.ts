import type { Repository } from "../db";
import { backfillJobs } from "../pipeline/job-runner";
import { bounds, listYears } from "@/shared/backfill-range";
import { parseReadScope } from "@/shared/backfill-range";
import { InvalidInput } from "../http";
export function archiveQuery(request: Request) {
  const query = parseReadScope(new URL(request.url).searchParams);
  if (!query)
    throw new InvalidInput("补档年份无效，须选择 2000 至当前年的单年或完整区间");
  return query;
}
export function getBackfillStatus(repo: Repository, q: Record<string, string> = {}) {
  const { minYear, maxYear } = bounds();
  const lo = Number(
    q.yearFrom ?? (q.year !== "classic" ? q.year : undefined) ?? minYear,
  );
  const hi = Number(q.yearTo ?? (q.year !== "classic" ? q.year : undefined) ?? maxYear);
  const years = listYears(minYear, maxYear);
  const yearHistogram: Record<string, number> = Object.fromEntries(
    years.map((y) => [y, 0]),
  );
  const byDirection: Record<string, number> = Object.create(null);
  const byYear = { "2026": 0, "2025": 0, "2024": 0, pre2024: 0 };
  return repo.client.transaction(() => {
    const args = {
      lo: String(lo),
      hi: String(hi + 1),
      venue: q.venueId ?? null,
      dir: q.directionId ?? null,
      classic: q.year === "classic" ? 1 : 0,
      years: q.years ? JSON.stringify(q.years.split(",").map(Number)) : null,
    };
    const where = ` FROM radar_entries e JOIN radar_items i ON i.id=e.radar_item_id
 WHERE e.stream='backfill' AND (@venue IS NULL OR i.venue_id=@venue)
 AND (@dir IS NULL OR EXISTS(SELECT 1 FROM json_each(e.direction_ids_json) WHERE value=@dir))
 AND (@years IS NULL OR CAST(substr(coalesce(nullif(e.publication_date,''),i.published_at),1,4) AS INTEGER) IN (SELECT value FROM json_each(@years)))
 AND (@classic=0 OR e.classic=1)
 AND coalesce(nullif(e.publication_date,''),i.published_at)>=@lo
 AND coalesce(nullif(e.publication_date,''),i.published_at)<@hi`;
    const db = repo.client;
    const rows = db
      .prepare<[typeof args], { y: number; n: number; c: number }>(
        `SELECT CAST(substr(coalesce(nullif(e.publication_date,''),i.published_at),1,4) AS INTEGER) y,count(*) n,sum(e.classic) c` +
          where +
          " GROUP BY y",
      )
      .all(args);
    let classics = 0,
      total = 0;
    for (const { y, n, c } of rows) {
      if (!(y in yearHistogram)) continue;
      yearHistogram[y] = n;
      total += n;
      classics += c;
      if (y < 2024) byYear.pre2024 += n;
      else if (y === 2024 || y === 2025 || y === 2026) byYear[y] += n;
    }
    for (const row of db
      .prepare<[typeof args], { id: string; n: number }>(
        "SELECT value id,count(DISTINCT radar_item_id) n FROM (SELECT e.radar_item_id,e.direction_ids_json" +
          where +
          "),json_each(direction_ids_json) GROUP BY value",
      )
      .all(args))
      byDirection[row.id] = row.n;
    const byVenueCount = db
      .prepare("SELECT count(DISTINCT i.venue_id)" + where)
      .pluck()
      .get(args) as number;
    const totalVenues = repo
      .listVenues()
      .filter((v) => v.enabled && (!q.venueId || q.venueId === v.id)).length;
    const coverage = db
      .prepare<
        [string | null, string | null],
        {
          year: number;
          complete: number;
          unavailable: number;
          failed: number;
          n: number;
          scanned: number;
          matched: number;
        }
      >(
        `SELECT year,sum(status='complete' AND total_scanned>0 AND last_error IS NULL) complete,sum(status='unavailable') unavailable,sum(status='failed') failed,count(*) n,sum(total_scanned) scanned,sum(matched_count) matched FROM venue_year_coverage c JOIN venues v ON c.venue_id=v.id WHERE v.enabled=1 AND (? IS NULL OR v.id=?) GROUP BY year`,
      )
      .all(args.venue, args.venue);
    const yearCoverage = years.map((year) => {
      const row = coverage.find((r) => r.year === year);
      const status = !row
        ? "pending"
        : row.unavailable === totalVenues
          ? "unavailable"
          : row.complete + row.unavailable === totalVenues
            ? "complete"
            : row.failed && !row.complete
              ? "failed"
              : "partial";
      return {
        year,
        status,
        paperCount: yearHistogram[year],
        coveredVenues: row?.complete ?? 0,
        totalVenues,
        unavailableVenues: row?.unavailable ?? 0,
        totalScanned: row?.scanned ?? 0,
        matchedCount: row?.matched ?? 0,
      };
    });
    return {
      minYear,
      maxYear,
      total,
      byYear,
      classics,
      yearHistogram,
      yearCoverage,
      byVenueCount,
      byDirection,
      ...backfillJobs(repo),
    };
  })();
}
