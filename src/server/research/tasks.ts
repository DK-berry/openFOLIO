import { randomUUID } from "node:crypto";
import { z } from "zod";
import { researchTask, taskInput, taskPatch } from "@/shared/research-tasks";
import { libraryEndpoint, body, getId, type Context, InvalidInput } from "../v7-http";
import { listDeadlines } from "../deadlines";
import type { Repository } from "../db";

const columns =
  "SELECT id,kind,title,radar_item_id AS radarItemId,source_url AS sourceUrl,paper_id AS paperId,due_date AS dueDate,note,status,completed_at AS completedAt,created_at AS createdAt,updated_at AS updatedAt FROM research_tasks";
function task(repo: Repository, id: string) {
  const row = repo.client.prepare(columns + " WHERE id=?").get(id);
  if (row) return researchTask.parse(row);
}
export function createTask(repo: Repository, data: z.input<typeof taskInput>) {
  const input = taskInput.parse(data);
  if (input.paperId && !repo.getPaper(input.paperId))
    throw new InvalidInput("关联文献不存在");
  if (input.radarItemId) {
    const item = repo.client
      .prepare("SELECT external_url AS url FROM radar_items WHERE id=?")
      .get(input.radarItemId) as { url: string } | undefined;
    if (!item) throw new InvalidInput("关联条目不存在");
    input.sourceUrl ??= taskInput.shape.sourceUrl.safeParse(item.url).data ?? null;
  }
  const id = randomUUID(),
    now = new Date().toISOString();
  repo.client
    .prepare(
      "INSERT INTO research_tasks(id,kind,title,radar_item_id,source_url,paper_id,due_date,note,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
    )
    .run(
      id,
      input.kind,
      input.title,
      input.radarItemId ?? null,
      input.sourceUrl ?? null,
      input.paperId ?? null,
      input.dueDate ?? null,
      input.note ?? null,
      now,
      now,
    );
  return task(repo, id);
}
export function reminders(repo: Repository, now = Date.now()) {
  const get = repo.client.prepare(
    "SELECT submitted_at AS submittedAt,dismissed_at AS dismissedAt FROM deadline_reminder_state WHERE edition_id=? AND node_kind=?",
  );
  return listDeadlines(repo, { scope: "tracked" }, now)
    .items.flatMap((edition) =>
      edition.milestones.flatMap((m) => {
        const at = Date.parse(m.dateIso);
        if (
          at < now ||
          at > now + 14 * 86400000 ||
          !["abstract", "submission", "camera_ready"].includes(m.type)
        )
          return [];
        const key = m.type + "-" + at;
        const state = get.get(edition.id, key) as
          | { submittedAt: string | null; dismissedAt: string | null }
          | undefined;
        if (state?.dismissedAt) return [];
        return [
          {
            id: edition.id + "-" + key,
            editionId: edition.id,
            nodeKind: key,
            title: edition.title + " · " + m.label,
            dateIso: m.dateIso,
            submitted: !!state?.submittedAt,
          },
        ];
      }),
    )
    .sort((a, b) => a.dateIso.localeCompare(b.dateIso));
}
export const list = (r?: Request) =>
  libraryEndpoint(r, (repo) => ({
    tasks: repo.client
      .prepare(
        columns + " ORDER BY status DESC,due_date IS NULL,due_date,created_at DESC",
      )
      .all()
      .map((v) => researchTask.parse(v)),
    upcomingDeadlines: reminders(repo),
  }));
export const add = (r: Request) =>
  libraryEndpoint(r, async (repo) => createTask(repo, await body(r, taskInput)), 201);
export const update = (r: Request, c: Context) =>
  libraryEndpoint(r, async (repo) => {
    const id = await getId(c),
      patch = await body(r, taskPatch);
    return repo.client
      .transaction(() => {
        const old = task(repo, id);
        if (!old) return;
        const updated = { ...old, ...patch },
          now = new Date().toISOString();
        const done = patch.completed ?? updated.status === "done";
        repo.client
          .prepare(
            "UPDATE research_tasks SET title=?,note=?,due_date=?,status=?,completed_at=?,revision=revision+1,updated_at=? WHERE id=?",
          )
          .run(
            updated.title,
            updated.note,
            updated.dueDate,
            done ? "done" : "open",
            done ? (old.completedAt ?? now) : null,
            now,
            id,
          );
        if (done && patch.syncReadStatus && old.kind === "reading" && old.paperId)
          repo.updatePaper(old.paperId, { readStatus: "read" });
        return task(repo, id);
      })
      .immediate();
  });
export const remove = (r: Request, c: Context) =>
  libraryEndpoint(r, async (repo) => {
    if (
      repo.client.prepare("DELETE FROM research_tasks WHERE id=?").run(await getId(c))
        .changes
    )
      return { ok: true };
  });
export const reminder = (r: Request, c: Context) =>
  libraryEndpoint(r, async (repo) => {
    const id = await getId(c);
    const { action } = await body(
      r,
      z.strictObject({ action: z.enum(["submitted", "dismiss", "reset"]) }),
    );
    const item = reminders(repo).find((d) => d.id === id);
    if (!item) return;
    const at = new Date().toISOString();
    repo.client
      .prepare("INSERT OR REPLACE INTO deadline_reminder_state VALUES(?,?,?,?)")
      .run(
        item.editionId,
        item.nodeKind,
        action === "submitted" ? at : null,
        action === "dismiss" ? at : null,
      );
    return { ok: true };
  });

export const clearCompleted = (request: Request) =>
  libraryEndpoint(request, (repo) => {
    const q = new URL(request.url).searchParams;
    if (q.size !== 1 || q.get("completed") !== "1")
      throw new InvalidInput("请指定清理已完成待办");
    return {
      deleted: repo.client
        .prepare("DELETE FROM research_tasks WHERE status='done'")
        .run().changes,
    };
  });
