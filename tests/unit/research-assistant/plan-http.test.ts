import { randomUUID } from "node:crypto";
import { it, expect } from "vitest";
import { planAction, planCommit, reviewGroups } from "@/shared/plan-http-v2";

const binding = {
  gateId: randomUUID(),
  planRev: 1,
  draftRev: 2,
  revision: 3,
  previewDigest: "d".repeat(64),
};
const base = { v: 2, expectedSeq: 4 };
const decision = {
  ...binding,
  choice: "apply_selected",
  selectedIds: ["row2"],
  requestId: "submit",
};
const apply = { ...base, kind: "submit", permitId: randomUUID(), decision };
it("accepts an explicit selection and decision, never a client-authored preview", () => {
  expect(planAction.parse(apply)).toEqual(apply);
  expect(
    planAction.parse({ ...base, kind: "select", binding, requestId: "select", selectedIds: [] }),
  ).toBeDefined();
  for (const bad of [
    { gate: binding },
    { draft: {} },
    { libraryScope: "x" },
    { permitId: null },
    { expectedSeq: 0 },
    { decision: { ...decision, choice: "discard" } },
    { decision: { ...decision, selectedIds: [] } },
    { decision: { ...decision, selectedIds: ["row2", "row2"] } },
  ]) {
    expect(planAction.safeParse({ ...apply, ...bad }).success).toBe(false);
  }
});
it("approves groups from card IDs and an explicit attribution only", () => {
  const member = { id: randomUUID(), role: "author_goal", direction: "question" };
  const g = { question: "Effect?", relation: "independent", members: [member] };
  expect(reviewGroups.parse([g])).toEqual([g]);
  for (const bad of [
    { ...member, quote: "trust me" },
    { ...member, direction: "negative" },
  ])
    expect(reviewGroups.safeParse([{ ...g, members: [bad] }]).success).toBe(false);
  expect(reviewGroups.safeParse([{ ...g, relation: "confirmed" }]).success).toBe(false);
});
it("requires exact row-by-row delivery totals and a complete undo partition", () => {
  const row = { rowId: "row2", paperId: "a", taskId: "t", action: "create", outcome: "pending" };
  const x = {
    mode: "live",
    receiptId: randomUUID(),
    requestId: "go",
    committedRowIds: ["row2"],
    created: 1,
    reused: 0,
    canUndo: true,
    undone: false,
    undoneCount: 0,
    preservedCount: 0,
    rows: [row],
  };
  expect(planCommit.parse(x)).toEqual(x);
  for (const bad of [
    { rows: [] },
    { created: 2 },
    { committedRowIds: ["a"] },
    { undone: true },
    { rows: [{ ...row, outcome: "removed" }] },
  ])
    expect(planCommit.safeParse({ ...x, ...bad }).success).toBe(false);
});
