import { outputContext } from "@/i18n/server/request";
import { z } from "zod";
import {
  memoryInput,
  type MemorySuggestion,
  type ResearchMemory,
} from "@/shared/research-memory";
import { body, libraryEndpoint, getId, InvalidInput, type Context } from "../v7-http";
import { memoryState, memories, addMemory, reconcileFeedback } from "./memory";
export const listMemory = (r?: Request) => libraryEndpoint(r, memoryState);
export const createMemory = (r: Request) =>
  libraryEndpoint(
    r,
    async (repo) =>
      addMemory(repo, { ...(await body(r, memoryInput)), source: "manual" }),
    201,
  );
export const patchMemory = (r: Request, c: Context) =>
  libraryEndpoint(r, async (repo) => {
    const id = await getId(c),
      patch = await body(
        r,
        memoryInput.partial().extend({
          expectedRevision: z.int().positive().optional(),
          enabled: z.boolean().optional(),
        }),
      );
    const header = r.headers.get("if-match");
    const match = header?.match(/^"([1-9]\d*)"$/);
    const revision = match ? Number(match[1]) : patch.expectedRevision;
    if (
      header !== null &&
      (!match ||
        !Number.isSafeInteger(revision) ||
        (patch.expectedRevision !== undefined && patch.expectedRevision !== revision))
    )
      throw new InvalidInput("记忆版本无效");
    if (
      patch.content === undefined &&
      patch.category === undefined &&
      patch.enabled === undefined
    )
      throw new InvalidInput("请提供要编辑的内容");
    return repo.client
      .transaction(() => {
        const old = memories(repo).find((m) => m.id === id);
        if (!old) return;
        const conflict = (status: number) =>
          Response.json(
            {
              error: {
                code: status === 428 ? "REVISION_REQUIRED" : "CONFLICT",
                message: "记忆已更新，请保留草稿并刷新后重试",
                revision: old.revision,
              },
            },
            {
              status,
              headers: { "Cache-Control": "no-store", ETag: '"' + old.revision + '"' },
            },
          );
        if (
          (patch.category !== undefined || patch.content !== undefined) &&
          revision === undefined
        )
          return conflict(428);
        const changed = repo.client
          .prepare(
            `UPDATE research_memories
        SET category=coalesce(?,category),content=coalesce(?,content),enabled=coalesce(?,enabled),revision=revision+1,updated_at=?
        WHERE id=? AND deleted_at IS NULL AND revision=?`,
          )
          .run(
            patch.category ?? null,
            patch.content ?? null,
            patch.enabled === undefined ? null : Number(patch.enabled),
            new Date().toISOString(),
            id,
            revision ?? old.revision,
          );
        if (!changed.changes) return conflict(header ? 412 : 409);
        const item = memories(repo).find((m) => m.id === id)!;
        return Response.json(item, {
          headers: { "Cache-Control": "no-store", ETag: '"' + item.revision + '"' },
        });
      })
      .immediate();
  });
export const forgetMemory = (r: Request, c: Context) =>
  libraryEndpoint(r, async (repo) => {
    const id = await getId(c);
    const result = repo.client
      .prepare(
        "UPDATE research_memories SET deleted_at=?,revision=revision+1 WHERE id=? AND deleted_at IS NULL",
      )
      .run(new Date().toISOString(), id);
    if (result.changes) return { ok: true };
  });
export const restoreMemory = (r: Request) =>
  libraryEndpoint(r, async (repo) => {
    const { id } = await body(r, z.strictObject({ id: z.string() }));
    const result = repo.client
      .prepare(
        "UPDATE research_memories SET deleted_at=NULL,revision=revision+1 WHERE id=? AND deleted_at>=?",
      )
      .run(id, new Date(Date.now() - 6000).toISOString());
    if (!result.changes) throw new InvalidInput("撤销时间已过", undefined, 409);
    return { ok: true };
  });
export const settings = (r: Request) =>
  libraryEndpoint(r, async (repo) => {
    const { autoLearn } = await body(r, z.strictObject({ autoLearn: z.boolean() }));
    repo.client.transaction(() => {
      repo.client
        .prepare("UPDATE memory_settings SET auto_learn=?,revision=revision+1")
        .run(Number(autoLearn));
      if (!autoLearn) {
        repo.client.prepare("DELETE FROM memory_feedback").run();
        reconcileFeedback(repo);
      }
    })();
    return { ok: true, autoLearn };
  });
export const decide = (r: Request, c: Context) =>
  libraryEndpoint(r, async (repo) => {
    const id = await getId(c),
      { decision, content } = await body(
        r,
        z.strictObject({
          decision: z.enum(["accept", "dismiss"]),
          content: memoryInput.shape.content.optional(),
        }),
      );
    const db = repo.client;
    return db
      .transaction(() => {
        const source = db.prepare(
          "SELECT source FROM research_memory_suggestions WHERE id=? AND status='pending'",
        ).pluck().get(id);
        if (source === undefined) return;
        if (source !== "manual" && source !== "steward_chat") reconcileFeedback(repo);
        const item = db
          .prepare(
            "SELECT category,content,reason,source FROM research_memory_suggestions WHERE id=? AND status='pending'",
          )
          .get(id) as (MemorySuggestion & Pick<ResearchMemory, "source">) | undefined;
        if (!item) return;
        const memory =
          decision === "accept"
            ? addMemory(
                repo,
                { ...item, content: content ?? item.content },
                item.reason,
              )
            : undefined;
        if (!memory || (content && content !== item.content))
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
export const exportMemory = (r?: Request) => {
  const output = outputContext(r);
  const labels: Record<ResearchMemory["category"], string> = output.locale === "en-US"
    ? { direction: "Research direction", method: "Method", dislike: "Avoid", venue: "Venue", reading_style: "Reading style" }
    : { direction: "研究方向", method: "方法", dislike: "不感兴趣", venue: "刊会", reading_style: "阅读偏好" };
  return libraryEndpoint(
    r,
    (repo) =>
      new Response(
        (output.locale === "en-US" ? "# Research memory\n\n" : "# 科研记忆\n\n") +
          memories(repo)
            .map(
              (m) =>
                "- [" + (m.enabled ? "x" : " ") + "] " + labels[m.category] + " · " + m.content,
            )
            .join("\n"),
        {
          headers: {
            "Content-Language": output.locale,
            "Content-Type": "text/markdown; charset=utf-8",
            "Content-Disposition": 'attachment; filename="research-memory.md"',
            "Cache-Control": "no-store",
          },
        },
      ),
  );
};
