import { expect, it } from "vitest";
import { recommend } from "@/server/research/assistant/plan";
import { freezeRecent } from "@/server/research/assistant/selection";
import { snapshot, docs, groups, quotes, saved } from "./sample";

it("accounts for 30 saved papers, recommends five supported works and reports missing places", () => {
  expect(snapshot.papers).toHaveLength(30);
  const ranked = recommend(snapshot, groups, docs, quotes.toReversed());
  expect(ranked.picks.map((p) => p.source.paperId)).toEqual(["178", "527", "943", "924", "159"]);
  expect(ranked.shortfall).toBe(0);
  expect(ranked.picks.every((p) => p.newQuestion)).toBe(true);
  const partial = recommend(snapshot, groups, docs.slice(0, 3), [
    ...quotes,
    { ...quotes[0], paperId: "outside" },
  ]);
  expect(partial.picks).toHaveLength(3);
  expect(partial.shortfall).toBe(2);
  expect(recommend(snapshot, groups, docs, [])).toMatchObject({ picks: [], shortfall: 5 });
  expect(recommend(freezeRecent("scope", [], 0), [], [], [])).toMatchObject({
    picks: [],
    shortfall: 5,
  });
});

it("rejects incomplete, repeated, or out-of-snapshot question membership", () => {
  for (const change of [
    groups.slice(1),
    [...groups, groups[0]],
    [{ ...groups[0], paperIds: ["foreign"] }, ...groups.slice(1)],
    [{ ...groups[0], paperIds: [...groups[0].paperIds, "527"] }, ...groups.slice(1)],
  ]) {
    expect(() => recommend(snapshot, change, docs, quotes)).toThrow();
  }
});

it("does not spend two places on aliases and never substitutes an abstract for a required page", () => {
  const same = freezeRecent(
    "scope",
    saved.map((p) => (p.id === "527" ? { ...p, doi: saved[1].doi } : p)),
    Date.parse(snapshot.asOf),
  );
  expect(recommend(same, groups, docs, quotes).picks).toHaveLength(4);
  const refs = [{ paperId: "178", sourceKind: "abstract", quote: docs[0].abstract }];
  expect(recommend(snapshot, groups, docs, refs).picks).toHaveLength(1);
  expect(recommend(snapshot, groups, docs, refs, { requirePdf: true }).shortfall).toBe(5);
});

it("excludes review entries from ranking and replacement sources even with a matching cache", () => {
  const review = [
    { id: "review", question: "Needs review", paperIds: snapshot.papers.map((p) => p.id) },
  ];
  const choices = recommend(snapshot, review, docs, quotes, { requirePdf: true });
  expect(choices.picks).toEqual([]);
  expect(choices.sources.size).toBe(0);
  expect(choices.shortfall).toBe(5);
});

it("treats untyped legacy, topical and unconfirmed groups as preview-only", () => {
  for (const relation of [undefined, "related", "candidate", "needs_review"]) {
    const provisional = groups.map((g) => ({ ...g, relation }));
    const result = recommend(snapshot, provisional, docs, quotes);
    expect(result.sources.size).toBe(0);
    expect(result.shortfall).toBe(5);
  }
});
