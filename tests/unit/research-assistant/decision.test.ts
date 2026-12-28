import { expect, it } from "vitest";
import { decide, planPreview } from "@/server/research/assistant/decision";
import { recommend } from "@/server/research/assistant/plan";
import { createDraft } from "@/server/research/assistant/draft";
import { snapshot, docs, groups, quotes } from "./sample";

const choices = recommend(snapshot, groups, docs, quotes);
const draft = createDraft(choices, "2025-04-04");
const now = Date.parse("2025-04-04T09:00Z");
const owner = { libraryScope: "scope", itemId: "work", planRev: 1 };
const preview = planPreview(snapshot, choices, draft, { libraryScope: "scope", tasks: [] }).binding;
const gate = {
  ...owner,
  ...preview,
  gateId: "gate",
  revision: 1,
  state: "open" as const,
  expiresAt: new Date(now + 1000).toISOString(),
};
const decision = {
  requestId: "r1",
  gateId: "gate",
  revision: 1,
  planRev: 1,
  draftRev: 1,
  previewDigest: preview.previewDigest,
  choice: "apply_selected",
  selectedIds: ["row3", "row1"],
};
const current = { ...owner, ...preview, now };

it("binds an approval to one local item, plan, preview, allowed rows, and expiry", () => {
  const outcome = decide(gate, current, decision);
  expect(outcome).toMatchObject({
    action: "apply_selected",
    selectedIds: ["row3", "row1"],
    deduplicated: false,
  });
  for (const change of [
    { libraryScope: "other" },
    { itemId: "other" },
    { planRev: 2 },
    { now: now + 1000 },
    { draftRev: 2 },
    { previewDigest: "0".repeat(64) },
    { selectableIds: ["row1"] },
  ]) {
    expect(() => decide(gate, { ...current, ...change }, decision)).toThrow();
  }
  for (const change of [
    { choice: "activate_watch" },
    { grant: true },
    { selectedIds: ["other"] },
    { selectedIds: [] },
    { selectedIds: ["row1", "row1"] },
    { gateId: "other" },
    { revision: 2 },
    { draftRev: 2 },
    { planRev: 2 },
  ]) {
    expect(() => decide(gate, current, { ...decision, ...change })).toThrow();
  }
  expect(() => decide({ ...gate, state: "resolved" }, current, decision)).toThrow();
  expect(() =>
    planPreview(snapshot, recommend(snapshot, groups, [], quotes), draft, {
      libraryScope: "scope",
      tasks: [],
    }),
  ).toThrow("SOURCE_CHANGED");
});

it("replays a previously committed receipt without re-authorizing an action", () => {
  const { receipt } = decide(gate, current, decision);
  const closed = { ...gate, state: "resolved" as const };
  expect(decide(closed, { ...current, now: now + 3000 }, decision, receipt)).toMatchObject({
    action: "none",
    deduplicated: true,
  });
  expect(() => decide(closed, current, { ...decision, selectedIds: ["row1"] }, receipt)).toThrow();
  expect(() => decide(closed, { ...current, libraryScope: "b" }, decision, receipt)).toThrow();
});

it("only permits a reviewed watch with no row payload, never on free text", () => {
  const watch = {
    template: "field_watch" as const,
    selectableIds: [],
    draftRev: 0,
    previewDigest: "2".repeat(64),
  };
  const allow = {
    requestId: "w",
    gateId: "gate",
    revision: 1,
    planRev: 1,
    draftRev: 0,
    previewDigest: watch.previewDigest,
    choice: "activate_watch",
  };
  const check = (input: unknown) => decide({ ...gate, ...watch }, { ...current, ...watch }, input);
  expect(check(allow).action).toEqual("activate_watch");
  expect(check({ ...allow, choice: "discard" }).action).toBe("discard");
  expect(() => check({ ...allow, selectedIds: [] })).toThrow();
  expect(() => check("同意")).toThrow();
});
