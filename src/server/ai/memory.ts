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
export function promptPreview(repo: Repository, items = memories(repo)) {
  const lines: string[] = [];
  for (const item of items) {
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
    db.prepare(
      `INSERT INTO memory_feedback
      SELECT lower(hex(randomblob(16))),?, ?, substr(name,1,300),?,?
      FROM directions WHERE enabled=1 AND id IN (SELECT value FROM json_each(?))`,
    ).run(subject, category, source, Date.now() + 6500, JSON.stringify(ids));
  })();
}

export function suggestMemory(
  repo: Repository,
  item: Omit<MemorySuggestion, "id">,
  source: ResearchMemory["source"],
) {
  return insertSuggestions(repo, [{ ...item, source }])[0];
}

type Proposal = Omit<MemorySuggestion, "id"> & { source: ResearchMemory["source"] };
function insertSuggestions(repo: Repository, items: Proposal[]) {
  if (!items.length) return [];
  const db = repo.client;
  const rows = items.map(({ source, ...item }) => ({
    ...memorySuggestion.parse({ ...item, id: randomUUID() }),
    source,
  }));
  return db.transaction(() => {
    const data = JSON.stringify(rows);
    const ids = db
      .prepare(
        `WITH proposals AS (
      SELECT value->>'id' id,value->>'category' category,value->>'content' content,
        value->>'reason' reason,value->>'source' source,key FROM json_each(?)
    ) INSERT OR IGNORE INTO research_memory_suggestions(id,category,content,reason,source,created_at)
      SELECT p.id,p.category,p.content,p.reason,p.source,? FROM proposals p
      WHERE NOT EXISTS(SELECT 1 FROM research_memories WHERE category=p.category AND content=p.content COLLATE NOCASE)
        AND NOT EXISTS(SELECT 1 FROM memory_cooldowns WHERE category=p.category AND content=p.content AND until_at>?)
        AND NOT EXISTS(SELECT 1 FROM research_memory_suggestions WHERE status='pending' AND category=p.category AND content=p.content)
      GROUP BY p.category,p.content ORDER BY min(p.key)
      LIMIT (SELECT max(0,3-count(*)) FROM research_memory_suggestions WHERE status='pending')
      RETURNING id`,
      )
      .pluck()
      .all(data, new Date().toISOString(), Date.now());
    const accepted = rows.filter((row) => ids.includes(row.id));
    if (accepted.length)
      db.prepare(
        `INSERT INTO memory_suggestion_details
      SELECT value->>'id',value->>'scope',value->>'parentDirection',value->>'sampleCount'
      FROM json_each(?) WHERE value->>'scope' IS NOT NULL`,
      ).run(JSON.stringify(accepted));
    return accepted.map((row) => {
      const item: Partial<typeof row> = { ...row };
      delete item.source;
      return memorySuggestion.parse(item);
    });
  })();
}

// Count document frequency, never repetitions within one abstract. Raw text
// stays in the radar, only a short shared phrase survives confirmation.
const stop = new Set(
  "an the a of in at by and or with on for through using based from this that into to our is are we new study studies research method methods approach results data paper analysis via 关于 基于 研究 分析 方法 使用 通过 进行 本文 模型".split(
    " ",
  ),
);
const words = new Intl.Segmenter("zh", { granularity: "word" });
type Example = { title: string; abstract: string | null };
function subtopic(parent: string, samples: Example[]) {
  const counts = new Map<string, { hits: number; titles: number }>();
  const title = parent.normalize("NFKC").toLowerCase();
  for (const sample of samples) {
    const phrases = new Map<string, boolean>();
    for (const [index, text] of [sample.title, sample.abstract].entries()) {
      let last = "";
      for (const part of words.segment(
        (text ?? "").slice(0, 700).normalize("NFKC").toLowerCase(),
      )) {
        if (!part.segment.trim()) continue;
        const word = part.segment;
        if (
          !part.isWordLike ||
          word.length < 2 ||
          word.length > 28 ||
          stop.has(word) ||
          !/^\p{L}+$/u.test(word)
        ) {
          last = "";
          continue;
        }
        const phrase = last + (/\p{Script=Han}/u.test(last + word) ? "" : " ") + word;
        for (const key of [
          ...(last ? [phrase] : []),
          ...(/^(?:regression|simulation|clustering|forecasting|回归|仿真|聚类|预测)$/.test(
            word,
          )
            ? [word]
            : []),
        ]) {
          if (!title.includes(key) && !phrases.has(key)) phrases.set(key, index === 0);
        }
        last = word;
      }
    }
    for (const [key, inTitle] of phrases) {
      const count = counts.get(key) ?? { hits: 0, titles: 0 };
      count.hits++;
      if (inTitle) count.titles++;
      counts.set(key, count);
    }
  }
  return [...counts]
    .filter(([, c]) => c.hits >= Math.max(2, Math.ceil(samples.length * 0.6)))
    .sort((a, b) => b[1].titles - a[1].titles || b[1].hits - a[1].hits)[0]?.[0];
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
          .prepare(
            `WITH groups AS (
          SELECT category,content,source,count(DISTINCT subject_id) n
          FROM memory_feedback WHERE available_at<=? GROUP BY category,content,source
          HAVING n>=3 ORDER BY n DESC,category,content LIMIT 100
        ) SELECT g.*,json_group_array(json_object('title',i.title,'abstract',substr(i.abstract,1,700)))
          FILTER (WHERE i.id IS NOT NULL) samples,
          EXISTS(SELECT 1 FROM memory_feedback WHERE category='direction' AND content=g.content) positive
        FROM groups g LEFT JOIN memory_feedback f ON g.category='dislike' AND f.category=g.category
          AND f.content=g.content AND f.source=g.source AND f.available_at<=? AND f.subject_id LIKE 'triage:%'
        LEFT JOIN radar_items i ON i.id=substr(f.subject_id,8)
        GROUP BY g.category,g.content,g.source ORDER BY g.n DESC,g.category,g.content`,
          )
          .all(now, now) as (Pick<Proposal, "category" | "content" | "source"> & {
          samples: string;
          n: number;
          positive: number;
        })[];
        const proposals: Proposal[] = [];
        for (const { category, source, content, n, samples, positive } of evidence) {
          const base = {
            category,
            source,
            sampleCount: n,
            reason: "近期有 " + n + " 次相似的阅读反馈",
          };
          if (category !== "dislike") {
            proposals.push({ ...base, content, scope: "direction" });
            continue;
          }
          const topic = subtopic(content, JSON.parse(samples));
          if (!topic && positive) continue;
          const parentDirection = content.slice(0, 120);
          proposals.push({
            ...base,
            scope: "subtopic",
            parentDirection,
            content: topic
              ? "减少「" + parentDirection + "」中与「" + topic + "」有关的推送"
              : "减少「" +
                parentDirection +
                "」中与近期略过论文相似的推送，保留其他子主题",
          });
        }
        insertSuggestions(repo, proposals);
      }
      const items = memories(repo);
      return {
        autoLearn,
        items,
        promptPreview: promptPreview(repo, items),
        suggestions: db
          .prepare(
            "SELECT s.id,category,content,reason,d.scope,d.parent_direction parentDirection,d.sample_count sampleCount FROM research_memory_suggestions s LEFT JOIN memory_suggestion_details d ON d.id=s.id WHERE status='pending' ORDER BY created_at LIMIT 3",
          )
          .all()
          .map((row) =>
            memorySuggestion.parse(
              Object.fromEntries(
                Object.entries(row as object).filter(([, v]) => v !== null),
              ),
            ),
          ),
      };
    })
    .immediate();
}
