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
  const db = repo.client;
  db.transaction(() => {
    if (!learnEnabled(repo)) return;
    const removed = db.prepare("DELETE FROM memory_feedback WHERE subject_id=? AND source=?")
      .run(subject, source).changes;
    if (category) {
      const directions = db.prepare(
        "SELECT id,substr(name,1,300) name FROM directions WHERE enabled=1 AND id IN (SELECT value FROM json_each(?))",
      ).all(JSON.stringify(ids)) as { id: string; name: string }[];
      const insert = db.prepare(
        "INSERT INTO memory_feedback(id,subject_id,category,content,source,available_at) VALUES(?,?,?,?,?,?)",
      );
      const bind = db.prepare("INSERT INTO memory_feedback_directions VALUES(?,?)");
      const available = Date.now() + 6500;
      for (const direction of directions) {
        const id = randomUUID();
        insert.run(id, subject, category, direction.name, source, available);
        bind.run(id, direction.id);
      }
    }
    // Retire the old ID before later feedback could qualify again.
    if (removed) reconcileFeedback(repo);
  }).immediate();
}

export function suggestMemory(
  repo: Repository,
  item: Omit<MemorySuggestion, "id">,
  source: ResearchMemory["source"],
) {
  return insertSuggestions(repo, [{ ...item, source }])[0];
}

type Proposal = Omit<MemorySuggestion, "id"> & {
  source: ResearchMemory["source"];
  directionId?: string;
};
function insertSuggestions(repo: Repository, items: Proposal[]) {
  if (!items.length) return [];
  const db = repo.client;
  const rows = items.map(({ source, directionId, ...item }) => ({
    ...memorySuggestion.parse({ ...item, id: randomUUID() }),
    source,
    directionId,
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
      .all(data, new Date(Date.now()).toISOString(), Date.now());
    const accepted = rows.filter((row) => ids.includes(row.id));
    if (accepted.length) {
      db.prepare(
        `INSERT INTO memory_suggestion_details
      SELECT value->>'id',value->>'scope',value->>'parentDirection',value->>'sampleCount'
      FROM json_each(?) WHERE value->>'scope' IS NOT NULL`,
      ).run(JSON.stringify(accepted));
      db.prepare(
        `INSERT INTO memory_suggestion_directions
         SELECT value->>'id', value->>'directionId' FROM json_each(?)
         WHERE value->>'directionId' IS NOT NULL`,
      ).run(JSON.stringify(accepted));
    }
    return accepted.map((row) => {
      const item: Partial<typeof row> = { ...row };
      delete item.source;
      delete item.directionId;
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

const feedbackLifetime = 30 * 86400_000;

// Both the list and a stale page's direct decision must use the same rule.
// Legacy rows have no durable direction binding. Never infer one from a name.
function eligibleFeedback(repo: Repository, now: number, generate: boolean) {
  const evidence = repo.client.prepare(
    `WITH pending AS (
      SELECT DISTINCT p.direction_id FROM memory_suggestion_directions p
      JOIN research_memory_suggestions s ON s.id=p.suggestion_id WHERE s.status='pending'
    ), recent AS (
      SELECT f.*, b.direction_id FROM memory_feedback f
      JOIN memory_feedback_directions b ON b.feedback_id=f.id
      JOIN directions d ON d.id=b.direction_id AND d.enabled=1 AND f.content=substr(d.name,1,300)
      WHERE f.available_at>? AND (? OR b.direction_id IN pending)
        AND f.source IN ('triage_feedback','library_rating')
        AND f.category IN ('direction','dislike')
        AND (f.source='triage_feedback' OR f.category='direction')
        AND CASE
          WHEN f.subject_id GLOB 'triage:*' THEN f.source='triage_feedback' AND EXISTS (
            SELECT 1 FROM radar_items WHERE id=substr(f.subject_id,8))
          WHEN f.subject_id GLOB 'star:*' THEN f.source='library_rating' AND EXISTS (
            SELECT 1 FROM papers WHERE id=substr(f.subject_id,6))
          WHEN f.subject_id GLOB 'notes:*' THEN f.source='library_rating' AND EXISTS (
            SELECT 1 FROM papers WHERE id=substr(f.subject_id,7))
          ELSE length(trim(f.subject_id))>0 AND instr(f.subject_id,':')=0
        END
    ), groups AS (
      SELECT direction_id, category, content, source, count(DISTINCT subject_id) n
      FROM recent WHERE available_at<=?
      GROUP BY direction_id, category, content, source HAVING n>=3
      ORDER BY direction_id IN pending DESC, n DESC, category, content, direction_id LIMIT 100
    )
    SELECT g.*,json_group_array(json_object('title',i.title,'abstract',substr(i.abstract,1,700)))
        FILTER (WHERE i.id IS NOT NULL) samples,
      EXISTS(SELECT 1 FROM recent WHERE category='direction' AND direction_id=g.direction_id) positive
    FROM groups g LEFT JOIN recent f ON g.category='dislike' AND f.category=g.category
      AND f.direction_id=g.direction_id AND f.source=g.source
      AND f.available_at<=? AND f.subject_id LIKE 'triage:%'
    LEFT JOIN radar_items i ON i.id=substr(f.subject_id,8)
    GROUP BY g.direction_id,g.category,g.content,g.source
    ORDER BY g.n DESC,g.category,g.content,g.direction_id,g.source`,
  ).all(now - feedbackLifetime, Number(generate), now, now) as
    (Pick<Proposal, "category" | "content" | "source"> & {
      direction_id: string;
      samples: string;
      n: number;
      positive: number;
    })[];
  const proposals: Proposal[] = [];
  for (const { category, source, content, n, samples, positive, direction_id } of evidence) {
    const base = {
      category,
      source,
      directionId: direction_id,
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
        : "减少「" + parentDirection + "」中与近期略过论文相似的推送，保留其他子主题",
    });
  }
  return proposals;
}

// Called inside the caller's write transaction. Losing evidence is not a
// user dismissal: no cooldown and no changes to accepted or manual memories.
export function reconcileFeedback(repo: Repository, generate = false) {
  const db = repo.client;
  const pending = db.prepare(
    `SELECT s.id,s.source,s.category,s.content,s.created_at,b.direction_id,d.scope,d.sample_count,d.parent_direction
     FROM research_memory_suggestions s
     LEFT JOIN memory_suggestion_directions b ON b.suggestion_id=s.id
     LEFT JOIN memory_suggestion_details d ON d.id=s.id
     WHERE s.status='pending' AND s.source NOT IN ('manual','steward_chat')`,
  ).all() as {
    id: string; source: string; category: string; content: string; created_at: string;
    direction_id: string | null; scope: string | null; sample_count: number | null;
    parent_direction: string | null;
  }[];
  if (!pending.length && !generate) return;
  const now = Date.now();
  const eligible = learnEnabled(repo) ? eligibleFeedback(repo, now, generate) : [];
  for (const old of pending) {
    const created = Date.parse(old.created_at);
    const valid = eligible.find(p =>
      p.directionId === old.direction_id && p.source === old.source &&
      (p.parentDirection ?? null) === old.parent_direction &&
      p.category === old.category && p.scope === old.scope && p.content === old.content,
    );
    if (!valid || !(created > now - feedbackLifetime && created <= now)) {
      db.prepare(
        "UPDATE research_memory_suggestions SET status='expired',resolved_at=? WHERE id=? AND status='pending'",
      ).run(new Date(now).toISOString(), old.id);
    } else if (valid.sampleCount !== old.sample_count) {
      db.prepare("UPDATE memory_suggestion_details SET sample_count=? WHERE id=?")
        .run(valid.sampleCount, old.id);
      db.prepare("UPDATE research_memory_suggestions SET reason=? WHERE id=?")
        .run(valid.reason, old.id);
    }
  }
  if (generate) insertSuggestions(repo, eligible);
}

export function memoryState(repo: Repository) {
  const db = repo.client;
  return db
    .transaction(() => {
      const autoLearn = learnEnabled(repo), now = Date.now();
      db.prepare("DELETE FROM research_memories WHERE deleted_at < ?").run(
        new Date(now - 6000).toISOString(),
      );
      db.prepare("DELETE FROM memory_feedback WHERE available_at<=?").run(
        now - feedbackLifetime,
      );
      reconcileFeedback(repo, true);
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
