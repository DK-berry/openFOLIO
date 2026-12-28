import { expect, it } from "vitest";
import { freezeRecent } from "@/server/research/assistant/selection";

const now = Date.parse("2025-04-04T09:00Z");
const rows = Array.from({ length: 31 }, (_, i) => ({
  id: String(i).padStart(2, "0"),
  title: "Paper " + i,
  readStatus: "unread" as const,
  createdAt: new Date(now - Math.min(i, 29) * 1000).toISOString(),
  stamp: "a".repeat(64),
}));

it("freezes a bounded stable selection, including saved/read work and resolving ties by id", () => {
  const originals = structuredClone(rows).reverse();
  const snapshot = freezeRecent("library", originals, now);
  expect(snapshot.papers.map((p) => p.id)).toEqual(rows.slice(0, 30).map((r) => r.id));
  originals[1].title = "new";
  originals.push({ ...rows[0], id: "added" });
  expect(snapshot.papers.at(-1)?.title).toBe("Paper 29");
  expect(Object.isFrozen(snapshot.papers[0])).toBe(true);
  expect(Object.isFrozen(snapshot.papers)).toBe(true);
  expect(freezeRecent("other", rows, now).selectionDigest).not.toBe(snapshot.selectionDigest);
  expect(
    freezeRecent(
      "library",
      [...rows, { ...rows[0], id: "future", createdAt: new Date(now + 1).toISOString() }],
      now,
    ),
  ).toEqual(snapshot);
  expect(freezeRecent("library", [], now).papers).toHaveLength(0);
  expect(freezeRecent("library", [{ ...rows[0], readStatus: "read" }], now).papers).toHaveLength(1);
  expect(() => freezeRecent("library", [rows[0], rows[0]], now)).toThrow();
});
