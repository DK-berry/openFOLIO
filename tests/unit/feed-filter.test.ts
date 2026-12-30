import { expect, it } from "vitest";
import { effectiveScore, partitionRows } from "@/components/triage/feed-filter";

const row = (id: string, aiScore: number | null, entryScore?: number) => ({
  id,
  aiScore,
  ...(entryScore === undefined ? {} : { entryScore }),
});

it("shows only scored gems in the curated list when gems exist", () => {
  const rows = [
    row("top", 90),
    row("mid", 70),
    row("edge", 65),
    row("folded", 64),
    row("weak", 45),
    row("stock", 28),
    row("entry-low", 75, 45),
    row("unscored", null),
  ];
  const result = partitionRows(rows, "new", "curated");
  expect(result.visibleRows.map((item) => item.id)).toEqual([
    "top",
    "mid",
    "edge",
  ]);
  expect(effectiveScore(rows[6]!)).toBe(45);
  expect(effectiveScore(rows[7]!)).toBeNull();
});

it("keeps the Today preview first without changing regular inbox grouping", () => {
  const recent = row("today", 72);
  const older = row("previous", 97);
  const rows = [recent, older];
  const today = partitionRows(rows, "new", "curated", "feed");
  expect(today.useCuratedGrouping).toBe(false);
  expect(today.visibleRows).toEqual([recent, older]);
  expect(partitionRows(rows, "new", "curated").visibleRows).toEqual([
    older,
    recent,
  ]);
  expect(partitionRows(rows, "new", "top", "feed").visibleRows).toEqual([
    older,
  ]);
});

it("only exposes weak rows when all relevance is selected", () => {
  const weak = [row("aeon", 45), row("incoder", 45)];
  const hidden = partitionRows(weak, "new", "curated");
  expect(hidden.visibleRows).toEqual([]);
  expect(
    partitionRows(weak, "new", "all").visibleRows.map((item) => item.id),
  ).toEqual(["aeon", "incoder"]);
  expect(partitionRows(weak, "new", "top").visibleRows).toEqual([]);
});

it("does not apply new-item curated folding to saved or dismissed tabs", () => {
  const rows = [row("weak", 45), row("positive", 90)];
  expect(
    partitionRows(rows, "saved", "curated").visibleRows.map((item) => item.id),
  ).toEqual(["weak", "positive"]);
  expect(
    partitionRows(rows, "dismissed", "top").visibleRows.map((item) => item.id),
  ).toEqual(["positive"]);
});
