import { randomUUID } from "node:crypto";
import {
  type MemorySuggestion,
  type ResearchMemory,
  researchMemory,
  memorySuggestion,
} from "@/shared/research-memory";
import type { Repository } from "../db";

const columns =
  "id,revision,category,content,source,source_detail AS sourceDetail,enabled,created_at AS createdAt,updated_at AS updatedAt";
export function memories(repo: Repository) {
  const rows = repo.client
    .prepare(
      "SELECT " +
        columns +
        " FROM research_memories WHERE deleted_at IS NULL ORDER BY source='manual' DESC,updated_at DESC,id",
    )
    .all() as ResearchMemory[];
  return rows.map((row) => researchMemory.parse({ ...row, enabled: !!row.enabled }));
}
export function promptPreview(repo: Repository) {
  const lines: string[] = [];
  for (const item of memories(repo)) {
    if (!item.enabled) continue;
    const row = JSON.stringify([item.category, item.content]);
    if (lines.join("\n").length + row.length < 1200) lines.push(row);
  }
  return lines.join("\n");
}

export function learnEnabled(repo: Repository) {
  return !!repo.client
    .prepare("SELECT 1 FROM memory_settings WHERE auto_learn=1")
    .get();
}
export function addMemory(
  repo: Repository,
  input: Pick<ResearchMemory, "category" | "content" | "source">,
  detail?: string,
) {
  const id = randomUUID(),
    now = new Date().toISOString();
  repo.client
    .prepare(
      "INSERT INTO research_memories(id,category,content,source,source_detail,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
    )
    .run(id, input.category, input.content, input.source, detail ?? null, now, now);
  return memories(repo).find((m) => m.id === id);
}

// Only aggregate user-defined directions. Neither note text nor abstracts enter the feedback log.
export function rememberFeedback(
  repo: Repository,
  subject: string,
  ids: string[],
  category: "direction" | "dislike" | null,
  source: "triage_feedback" | "library_rating",
) {
  if (!learnEnabled(repo)) return;
  const db = repo.client;
  db.transaction(() => {
    db.prepare("DELETE FROM memory_feedback WHERE subject_id=?").run(subject);
    if (!category) return;
    for (const key of new Set(ids)) {
      const d = repo.getDirection(key);
      if (!d?.enabled) continue;
      db.prepare("INSERT INTO memory_feedback VALUES(?,?,?,?,?,?)").run(
        randomUUID(),
        subject,
        category,
        d.name.slice(0, 300),
        source,
        Date.now() + 6500,
      );
    }
  })();
}

export function suggestMemory(
  repo: Repository,
  item: Omit<MemorySuggestion, "id">,
  source: ResearchMemory["source"],
) {
  const suggestion = memorySuggestion.parse({ ...item, id: randomUUID() });
  const db = repo.client;
  const result = db
    .prepare(`INSERT OR IGNORE INTO research_memory_suggestions(id,category,content,reason,source,created_at)
 SELECT ?,?,?,?,?,? WHERE (SELECT count(*) FROM research_memory_suggestions WHERE status='pending')<3
 AND NOT EXISTS(SELECT 1 FROM research_memories WHERE category=? AND content=? COLLATE NOCASE)
 AND NOT EXISTS(SELECT 1 FROM memory_cooldowns WHERE category=? AND content=? AND until_at>?)`)
    .run(
      suggestion.id,
      item.category,
      item.content,
      item.reason,
      source,
      new Date().toISOString(),
      item.category,
      item.content,
      item.category,
      item.content,
      Date.now(),
    );
  if (result.changes) return suggestion;
}

export function memoryState(repo: Repository) {
  const db = repo.client,
    autoLearn = learnEnabled(repo),
    now = Date.now();
  return db
    .transaction(() => {
      db.prepare("DELETE FROM research_memories WHERE deleted_at < ?").run(
        new Date(now - 6000).toISOString(),
      );
      db.prepare("DELETE FROM memory_feedback WHERE available_at<?").run(
        now - 30 * 86400000,
      );
      if (autoLearn) {
        const evidence = db
          .prepare(`SELECT category,content,source,count(distinct subject_id) as n FROM memory_feedback
 WHERE available_at<=? GROUP BY category,content,source HAVING n>=3 ORDER BY n DESC,category,content LIMIT 100`)
          .all(now) as {
          category: MemorySuggestion["category"];
          content: string;
          source: ResearchMemory["source"];
          n: number;
        }[];
        for (const e of evidence)
          suggestMemory(
            repo,
            {
              category: e.category,
              content: e.content,
              reason: "近期有 " + e.n + " 次相似的阅读反馈",
            },
            e.source,
          );
      }
      return {
        autoLearn,
        items: memories(repo),
        promptPreview: promptPreview(repo),
        suggestions: db
          .prepare(
            "SELECT id,category,content,reason FROM research_memory_suggestions WHERE status='pending' ORDER BY created_at LIMIT 3",
          )
          .all()
          .map((row) => memorySuggestion.parse(row)),
      };
    })
    .immediate();
}
