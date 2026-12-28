import { z } from "zod";
import { id } from "@/shared/domain";
import { fingerprint, type ReadingDraft } from "@/shared/research-assistant-v2";
import { researchTask } from "@/shared/research-tasks";

// Project only relevant tasks in the active library. The adapter derives
// stamp from the full persisted task, including title, note and due date.
const task = z.strictObject({
  id,
  kind: researchTask.shape.kind,
  status: researchTask.shape.status,
  paperId: id,
  revision: z.int().nonnegative(),
  stamp: fingerprint,
});
export type TaskProjection = { libraryScope: string; tasks: readonly z.infer<typeof task>[] };

function byId(tasks: TaskProjection["tasks"]) {
  const parsed = z.array(task).parse(tasks);
  const rows = new Map(parsed.map((t) => [t.id, t]));
  if (rows.size !== parsed.length) throw Error("CONFLICT");
  return rows;
}

export function taskImpact(scope: string, plan: ReadingDraft, current: TaskProjection) {
  if (scope !== current.libraryScope) throw Error("CONFLICT");
  const open = [...byId(current.tasks).values()]
    .filter((t) => t.kind === "reading" && t.status === "open")
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return plan.rows.map(({ rowId, source }) => {
    const existing = open.find((t) => t.paperId === source.paperId);
    return existing
      ? { rowId, action: "reuse" as const, taskId: existing.id }
      : { rowId, action: "create" as const };
  });
}

const taskReceipt = z
  .strictObject({
    receiptId: id,
    libraryScope: id,
    itemId: id,
    created: z.array(task.refine((t) => t.kind === "reading" && t.status === "open")).max(5),
    reusedIds: z.array(id).max(5),
  })
  .refine((r) => {
    const ids = [...r.created.map((t) => t.id), ...r.reusedIds];
    return ids.length > 0 && ids.length <= 5 && new Set(ids).size === ids.length;
  });

// Trusted, unconsumed receipt only. This computes a diff, never executes it.
// Recheck and consume under the same writer lock as the conditional deletes.
export function planTaskUndo(
  stored: z.infer<typeof taskReceipt>,
  current: TaskProjection & { itemId: string },
) {
  const receipt = taskReceipt.parse(stored);
  if (receipt.libraryScope !== current.libraryScope || receipt.itemId !== current.itemId)
    throw Error("CONFLICT");
  const rows = byId(current.tasks);
  const removable: string[] = [];
  const preserved: { id: string; reason: "reused" | "missing" | "done" | "changed" }[] =
    receipt.reusedIds.map((id) => ({ id, reason: "reused" }));
  for (const entry of receipt.created) {
    const { id } = entry;
    const now = rows.get(id);
    if (!now) preserved.push({ id, reason: "missing" });
    else if (now.status === "done") preserved.push({ id, reason: "done" });
    else if (
      now.revision !== entry.revision ||
      now.stamp !== entry.stamp ||
      now.kind !== entry.kind ||
      now.paperId !== entry.paperId
    )
      preserved.push({ id, reason: "changed" });
    else removable.push(id);
  }
  return { removable, preserved };
}
