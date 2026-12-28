import { expect, it } from "vitest";
import { planPreview } from "@/server/research/assistant/decision";
import { planTaskUndo } from "@/server/research/assistant/effects";
import { recommend } from "@/server/research/assistant/plan";
import { createDraft } from "@/server/research/assistant/draft";
import { snapshot, docs, groups, quotes } from "./sample";

const choices = recommend(snapshot, groups, docs, quotes);
const draft = createDraft(choices, "2025-04-04");
const owner = { libraryScope: "scope", itemId: "work" };
const tasks = draft.rows.map(({ source }, i) => ({
  id: "task" + i,
  kind: "reading" as const,
  status: "open" as const,
  paperId: source.paperId,
  revision: 1,
  stamp: "a".repeat(64),
}));

it("binds approval to the actual impact of reusing open reading tasks", () => {
  const preview = planPreview(snapshot, choices, draft, {
    libraryScope: "scope",
    tasks: [tasks[0], { ...tasks[1], status: "done" }, { ...tasks[2], kind: "custom" }],
  });
  expect(preview.impact.filter((e) => e.action === "create")).toHaveLength(4);
  expect(preview.impact[0]).toEqual({ rowId: "row1", action: "reuse", taskId: "task0" });
  expect(preview.binding.previewDigest).not.toBe(
    planPreview(snapshot, choices, draft, { libraryScope: "scope", tasks: [] }).binding
      .previewDigest,
  );
  expect(() => planPreview(snapshot, choices, draft, { libraryScope: "b", tasks })).toThrow(
    "CONFLICT",
  );
});

it("only proposes undo for owned, untouched and still-open tasks", () => {
  const receipt = {
    ...owner,
    receiptId: "approved",
    created: tasks.slice(1),
    reusedIds: [tasks[0].id],
  };
  const changed = [
    tasks[0],
    { ...tasks[1], revision: 2 },
    { ...tasks[2], status: "done" as const },
    tasks[3],
    tasks[4],
  ];
  const current = { ...owner, tasks: changed };
  const result = planTaskUndo(receipt, current);
  expect(result.removable).toEqual(["task3", "task4"]);
  expect(result.preserved).toEqual([
    { id: "task0", reason: "reused" },
    { id: "task1", reason: "changed" },
    { id: "task2", reason: "done" },
  ]);
  const missing = planTaskUndo(receipt, {
    ...current,
    tasks: [{ ...tasks[3], stamp: "b".repeat(64) }],
  });
  expect(missing.removable).toEqual([]);
  expect(missing.preserved).toContainEqual({ id: "task4", reason: "missing" });
  expect(() => planTaskUndo(receipt, { ...current, libraryScope: "other" })).toThrow("CONFLICT");
  expect(() => planTaskUndo(receipt, { ...current, itemId: "other" })).toThrow("CONFLICT");
  expect(() => planTaskUndo({ ...receipt, reusedIds: [tasks[1].id] }, current)).toThrow();
});
