import { z } from "zod";
import {
  memoryInput,
  type MemorySuggestion,
  type ResearchMemory,
} from "@/shared/research-memory";
import { body, endpoint, getId, InvalidInput, type Context } from "../v7-http";
import { memoryState, memories, addMemory } from "./memory";
export const listMemory = () => endpoint(memoryState);
export const createMemory = (r: Request) =>
  endpoint(
    async (repo) =>
      addMemory(repo, { ...(await body(r, memoryInput)), source: "manual" }),
    201,
  );
export const patchMemory = (r: Request, c: Context) =>
  endpoint(async (repo) => {
    const id = await getId(c),
      patch = await body(
        r,
        memoryInput
          .partial()
          .extend({
            expectedRevision: z.int().positive().optional(),
            enabled: z.boolean().optional(),
          }),
      );
    const old = memories(repo).find((m) => m.id === id);
    if (!old) return;
    const changed = repo.client
      .prepare(
        "UPDATE research_memories SET category=?,content=?,enabled=?,revision=revision+1,updated_at=? WHERE id=? AND deleted_at IS NULL AND revision=?",
      )
      .run(
        patch.category ?? old.category,
        patch.content ?? old.content,
        Number(patch.enabled ?? old.enabled),
        new Date().toISOString(),
        id,
        patch.expectedRevision ?? old.revision,
      );
    if (!changed.changes)
      throw new InvalidInput("记忆已更新，请保留草稿并刷新后重试", undefined, 409);
    return memories(repo).find((m) => m.id === id);
  });
export const forgetMemory = (_: Request, c: Context) =>
  endpoint(async (repo) => {
    const id = await getId(c);
    const result = repo.client
      .prepare(
        "UPDATE research_memories SET deleted_at=? WHERE id=? AND deleted_at IS NULL",
      )
      .run(new Date().toISOString(), id);
    if (result.changes) return { ok: true };
  });
export const restoreMemory = (r: Request) =>
  endpoint(async (repo) => {
    const { id } = await body(r, z.strictObject({ id: z.string() }));
    const result = repo.client
      .prepare(
        "UPDATE research_memories SET deleted_at=NULL WHERE id=? AND deleted_at>=?",
      )
      .run(id, new Date(Date.now() - 6000).toISOString());
    if (!result.changes) throw new InvalidInput("撤销时间已过", undefined, 409);
    return { ok: true };
  });
export const settings = (r: Request) =>
  endpoint(async (repo) => {
    const { autoLearn } = await body(r, z.strictObject({ autoLearn: z.boolean() }));
    repo.client.transaction(() => {
      repo.client
        .prepare("UPDATE memory_settings SET auto_learn=?,revision=revision+1")
        .run(Number(autoLearn));
      if (!autoLearn) repo.client.prepare("DELETE FROM memory_feedback").run();
    })();
    return { ok: true, autoLearn };
  });
export const decide = (r: Request, c: Context) =>
  endpoint(async (repo) => {
    const id = await getId(c),
      { decision } = await body(
        r,
        z.strictObject({ decision: z.enum(["accept", "dismiss"]) }),
      );
    const db = repo.client;
    return db
      .transaction(() => {
        const item = db
          .prepare(
            "SELECT category,content,reason,source FROM research_memory_suggestions WHERE id=? AND status='pending'",
          )
          .get(id) as (MemorySuggestion & Pick<ResearchMemory, "source">) | undefined;
        if (!item) return;
        const memory =
          decision === "accept" ? addMemory(repo, item, item.reason) : undefined;
        if (!memory)
          db.prepare("INSERT OR REPLACE INTO memory_cooldowns VALUES(?,?,?)").run(
            item.category,
            item.content,
            Date.now() + 30 * 86400000,
          );
        db.prepare(
          "UPDATE research_memory_suggestions SET status=?,resolved_at=?,accepted_memory_id=? WHERE id=?",
        ).run(
          memory ? "accepted" : "dismissed",
          new Date().toISOString(),
          memory?.id ?? null,
          id,
        );
        return { ok: true, memory };
      })
      .immediate();
  });
export const exportMemory = () =>
  endpoint(
    (repo) =>
      new Response(
        "# 科研记忆\n\n" +
          memories(repo)
            .map(
              (m) =>
                "- [" + (m.enabled ? "x" : " ") + "] " + m.category + " · " + m.content,
            )
            .join("\n"),
        {
          headers: {
            "Content-Type": "text/markdown; charset=utf-8",
            "Content-Disposition": 'attachment; filename="research-memory.md"',
            "Cache-Control": "no-store",
          },
        },
      ),
  );
