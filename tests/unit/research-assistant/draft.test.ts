import { expect, it } from "vitest";
import { recommend } from "@/server/research/assistant/plan";
import { createDraft, editDraft, undoEdit } from "@/server/research/assistant/draft";
import { snapshot, docs, groups, quotes, saved } from "./sample";

const extra = { ...docs[0], paperId: "58", stamp: saved[0].stamp };
const choices = recommend(
  snapshot,
  groups,
  [...docs, extra],
  [...quotes, { paperId: "58", sourceKind: "abstract", quote: extra.abstract }],
);
const original = createDraft(choices, "2025-04-04");
const edit = {
  requestId: "edit-1",
  planRev: 1,
  expectedDraftRev: 1,
  ops: [
    { op: "replace", rowId: "row1", paperId: "58" },
    { op: "update", rowId: "row1", goal: "Check setup", dueDate: "2025-04-16", note: "Read first" },
    { op: "move", rowId: "row1", to: 2 },
    { op: "rename", groupId: "q0", question: "Which evidence helps?" },
    { op: "regroup", paperId: "178", groupId: "q1" },
  ],
};

it("edits a local draft, rebinds the source on replacement, and undoes as a new revision", () => {
  expect(original.rows.map((r) => r.dueDate)).toEqual([
    "2025-04-07",
    "2025-04-08",
    "2025-04-09",
    "2025-04-10",
    "2025-04-11",
  ]);
  const { draft, receipt } = editDraft(snapshot, choices, original, edit);
  expect(draft.rows[2]).toMatchObject({
    rowId: "row1",
    source: { paperId: "58", sourceKind: "abstract" },
    goal: "Check setup",
    dueDate: "2025-04-16",
    note: "Read first",
  });
  expect(draft.rows[2].source).not.toHaveProperty("page");
  expect(draft.groups[1].paperIds).toContain("178");
  expect(draft.groups[0].question).toBe("Which evidence helps?");
  expect(original.rows[0].source).toEqual(quotes[0]);
  expect(draft.draftRev).toBe(2);
  expect(() => editDraft(snapshot, choices, original, { ...edit, planRev: 2 })).toThrow("CONFLICT");
  const restored = undoEdit(snapshot, choices, draft, receipt);
  expect(restored).toEqual({ ...original, draftRev: 3 });
  expect(() => editDraft(snapshot, choices, restored, { ...edit, expectedDraftRev: 2 })).toThrow(
    "CONFLICT",
  );
  expect(() => undoEdit(snapshot, choices, restored, receipt)).toThrow("CONFLICT");
  expect(() =>
    undoEdit(
      snapshot,
      recommend(
        snapshot,
        groups,
        [extra],
        [{ paperId: "58", sourceKind: "abstract", quote: extra.abstract }],
      ),
      draft,
      receipt,
    ),
  ).toThrow("SOURCE_CHANGED");
});

it("rejects stale, fabricated and duplicate replacements atomically", () => {
  for (const op of [
    { op: "replace", rowId: "row1", paperId: "527" },
    { op: "replace", rowId: "row1", paperId: "missing" },
    { op: "update", rowId: "row1", page: 9 },
    { op: "update", rowId: "row1", dueDate: "2025-02-30" },
    { op: "regroup", paperId: "unknown", groupId: "q0" },
  ]) {
    expect(() =>
      editDraft(snapshot, choices, original, { ...edit, ops: [edit.ops[1], op] }),
    ).toThrow();
    expect(original.rows[0].note).toBe("");
  }
  expect(() => editDraft(snapshot, choices, original, { ...edit, expectedDraftRev: 0 })).toThrow();
});

it("cannot move a selected row into the unverified partition or introduce it via replacement", () => {
  const split = [{ ...groups[0], id: "review", question: "Needs review" }, ...groups.slice(1)];
  const pool = recommend(snapshot, split, docs, quotes, { requirePdf: true });
  const draft = createDraft(pool, "2025-04-04");
  expect(draft.rows).toHaveLength(4);
  for (const op of [
    { op: "regroup", paperId: "527", groupId: "review" },
    { op: "replace", rowId: "row1", paperId: "178" },
  ])
    expect(() => editDraft(snapshot, pool, draft, { ...edit, ops: [op] })).toThrow();
});
