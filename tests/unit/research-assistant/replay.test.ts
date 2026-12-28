import { expect, it } from "vitest";
import { fieldWatchSpec } from "@/shared/research-assistant-v2";
import { dueFriday, watchCalendar } from "@/server/research/assistant/calendar";
import { previewField, type ScopeInput } from "@/server/research/assistant/scope";
import { freezeRecent, restoreRecent } from "@/server/research/assistant/selection";
import { saved, snapshot } from "./sample";

const spec = fieldWatchSpec.parse({
  directionId: "d",
  zone: "Asia/Shanghai",
  termMonths: 6,
  publicationWindow: "any",
  includeExisting: true,
});
it("simulates all 26 Shanghai Fridays without a scheduler or timer", () => {
  const startsAt = Date.parse("2025-01-31T16:00:00+08:00");
  const rule = { libraryScope: "a", ruleId: "r", spec, startsAt, state: "active" as const };
  const first = Date.parse("2025-01-31T17:00:00+08:00");
  expect(watchCalendar(spec, startsAt)).toMatchObject({
    endsAtExclusive: "2025-07-31T08:00:00.000Z",
    lastSlot: "2025-07-25T09:00:00.000Z",
  });
  let claimedThrough: string | undefined;
  const keys = new Set<string>();
  for (let i = 0; i < 26; i++) {
    const time = first + i * 7 * 86400000;
    expect(dueFriday({ ...rule, claimedThrough }, time - 60_000)).toBeNull();
    const slot = dueFriday({ ...rule, claimedThrough }, time)!;
    expect(slot.coalesced).toBe(0);
    keys.add(slot.key);
    claimedThrough = slot.day;
    expect(dueFriday({ ...rule, claimedThrough }, time + 60_000)).toBeNull();
  }
  expect(keys.size).toBe(26);
  expect(dueFriday(rule, Date.parse("2025-08-01T09:00:00Z"))).toBeNull();
});

const context = {
  libraryScope: "a",
  scheduledDay: "2025-04-04",
  coverage: "complete" as const,
  activeDirection: { id: "d", revision: "r1" },
};

it("replays a mixed paper and radar projection of the 30 public identifiers", () => {
  const states: Record<string, "read" | "unread" | "reading" | "archived"> = {
    "58": "read",
    "178": "unread",
    "527": "reading",
    "943": "archived",
  };
  const papers = saved.map((p) => ({
    ...p,
    kind: "paper" as const,
    readStatus: states[p.id] ?? "unread",
    publishedAt: "2024-11",
    directionIds: states[p.id] ? ["d"] : [],
  }));
  const rows: ScopeInput["rows"] = [
    ...papers,
    ...papers
      .filter((p) => ["58", "178", "159"].includes(p.id))
      .map((p) => ({
        ...p,
        kind: "radar" as const,
        id: "r" + p.id,
        triageStatus: "new" as const,
      })),
  ];
  const first = previewField(spec, { ...context, rows });
  expect(first.items.map((p) => p.id)).toEqual(["178", "527"]);
  expect(first.excluded).toMatchObject({ read: 1, archived: 1, duplicate: 2 });
  const current = rows.map((p) => (p.id === "527" ? { ...p, readStatus: "read" as const } : p));
  expect(previewField(spec, { ...context, rows: current }).items.map((p) => p.id)).toEqual(["178"]);
  const history = [{ ...papers[1], disposition: "delivered" as const }];
  expect(
    previewField(spec, {
      ...context,
      rows: current.map((p) => ({ ...p, title: "Changed" })),
      history,
    }).items,
  ).toEqual([]);
});

it("keeps a failed scan distinct from a complete empty week and counts all local hits", () => {
  const complete = previewField(spec, { ...context, rows: [] });
  const failed = previewField(spec, { ...context, rows: [], coverage: "failed" });
  expect(failed.coverage).toEqual("failed");
  expect(complete.previewDigest).not.toEqual(failed.previewDigest);
  const rows = Array.from({ length: 215 }, (_, i) => ({
    kind: "paper" as const,
    id: "p" + i,
    title: "Same",
    directionIds: ["d"],
    publishedAt: null,
    readStatus: "unread" as const,
  }));
  const partial = previewField(spec, { ...context, rows, coverage: "partial" });
  expect(partial.coverage).toBe("partial");
  expect(partial.items).toHaveLength(215);
});

it("rehydrates only the original library's ordered, intact freeze, even for small collections", () => {
  for (const size of [0, 3, 29, 30]) {
    const frozen = freezeRecent("scope", saved.slice(0, size), Date.parse(snapshot.asOf));
    expect(restoreRecent("scope", JSON.parse(JSON.stringify(frozen)))).toEqual(frozen);
    expect(frozen.papers).toHaveLength(size);
  }
  expect(() => restoreRecent("other", snapshot)).toThrow("SELECTION_CHANGED");
  expect(() =>
    restoreRecent("scope", { ...snapshot, papers: snapshot.papers.toReversed() }),
  ).toThrow("SELECTION_CHANGED");
  expect(() => restoreRecent("scope", { ...snapshot, papers: snapshot.papers.slice(1) })).toThrow(
    "SELECTION_CHANGED",
  );
});
