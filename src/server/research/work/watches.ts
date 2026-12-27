import type { OutputContext } from "@/i18n/core/locale";
import { randomUUID } from "node:crypto";
import { shanghaiDay, type Repository } from "@/server/db";
import { InvalidInput } from "@/server/http";
import type { DigestDeltaV1, WatchBindingViewV1 } from "@/shared/work-items-v1";
import { publicText } from "./public-text";
import { countScope, resolveScope, visitScope } from "./watch-scope";

type Scope = NonNullable<ReturnType<typeof resolveScope>>;
type Source = Pick<WatchBindingViewV1, "sourceType" | "sourceId">;
type Settings = Pick<WatchBindingViewV1, "schedule" | "enabled">;
type Binding = {
  id: string;
  name: string;
  source_type: Source["sourceType"];
  source_id: string;
  schedule: Settings["schedule"];
  scope_digest: string;
  cursor: number;
  last_checked_at: string;
  enabled: number;
  paused_reason: string | null;
  held: number;
  delta_json: string;
};
type Window = { start: string; end: string; delivered?: string; incomplete?: boolean };
type Member = {
  digest: string;
  pdf_digest: string | null;
  review_digest: string | null;
  pending_digest: string | null;
  pending_pdf_digest: string | null;
  pending_review_digest: string | null;
};
type Event = { kind: string; object_id: string; object_rev: string | null };
const missing = "跟进来源不可用，请重新检查范围";
const projection = `SELECT w.*, EXISTS(
  SELECT 1 FROM work_holds h WHERE h.kind='watch' AND h.object_id=w.id
) AS held FROM watch_bindings w`;
const pending = "watch_id=? AND pending_digest IS NOT NULL";

function binding(repo: Repository, key: string) {
  return repo.client.prepare<[string], Binding>(projection + " WHERE id=?").get(key);
}

function windowOf(w: Binding): Window {
  return { start: w.last_checked_at, end: w.last_checked_at, ...JSON.parse(w.delta_json) };
}

function view(repo: Repository, w: Binding): WatchBindingViewV1 {
  const count = repo.client.prepare("SELECT COUNT(*) FROM watch_members WHERE " + pending)
    .pluck().get(w.id) as number;
  return {
    id: w.id, name: w.name, sourceType: w.source_type, sourceId: w.source_id,
    schedule: w.schedule, enabled: Boolean(w.enabled && !w.held),
    pausedReason: w.paused_reason ?? undefined,
    lastCheckedAt: w.last_checked_at,
    pendingDeltaCount: w.held ? 0 : count,
  };
}

export function listWatches(repo: Repository) {
  return repo.client.prepare<[], Binding>(projection + " ORDER BY w.rowid DESC")
    .all().map(row => view(repo, row));
}

export function previewWatch(repo: Repository, source: Source) {
  const scope = resolveScope(repo, source.sourceType, source.sourceId);
  return scope ? { valid: true, matchedCount: countScope(repo, scope) }
    : { valid: false, matchedCount: 0, reason: missing };
}

function highWater(repo: Repository) {
  return repo.client.prepare(
    "SELECT COALESCE(MAX(seq),0) FROM work_events WHERE item_id IS NULL",
  ).pluck().get() as number;
}

// Capture membership and the corresponding outbox watermark under one write
// lock. A restored subscription cannot inherit an old delivery or its cursor.
function baseline(repo: Repository, key: string, scope: Scope, time: string) {
  const db = repo.client;
  db.prepare("DELETE FROM watch_members WHERE watch_id=?").run(key);
  const insert = db.prepare(`INSERT INTO watch_members
    (watch_id,subject_id,digest,pdf_digest,review_digest) VALUES(?,?,?,?,?)`);
  visitScope(repo, scope, undefined, m => insert.run(key, m.subject, m.digest, m.pdf, m.review));
  db.prepare(`UPDATE watch_bindings SET enabled=1,paused_reason=NULL,scope_digest=?,
    cursor=?,last_checked_at=?,delta_json=? WHERE id=?`)
    .run(scope.digest, highWater(repo), time, JSON.stringify({ start: time, end: time }), key);
  db.prepare("DELETE FROM work_holds WHERE kind='watch' AND object_id=?").run(key);
}

export function createWatch(
  repo: Repository,
  input: Source & Pick<WatchBindingViewV1, "name" | "schedule">,
) {
  return repo.client.transaction(() => {
    const scope = resolveScope(repo, input.sourceType, input.sourceId);
    if (!scope) throw new InvalidInput(missing);
    const key = randomUUID();
    const now = new Date().toISOString();
    repo.client.prepare(`INSERT INTO watch_bindings
      (id,name,source_type,source_id,scope_digest,schedule,last_checked_at,delta_json)
      VALUES(?,?,?,?,?,?,?,'{}')`)
      .run(key, input.name, input.sourceType, input.sourceId, scope.digest, input.schedule, now);
    baseline(repo, key, scope, now);
    return view(repo, binding(repo, key)!);
  }).immediate();
}

function nextTime(previous: string, now: number) {
  return new Date(Math.max(now, Date.parse(previous) + 1)).toISOString();
}

export function patchWatch(repo: Repository, key: string, patch: Partial<Settings>) {
  return repo.client.transaction(() => {
    const w = binding(repo, key);
    if (!w) return;
    if (patch.schedule) repo.client.prepare("UPDATE watch_bindings SET schedule=? WHERE id=?")
      .run(patch.schedule, key);
    if (patch.enabled === false) {
      repo.client.prepare("UPDATE watch_bindings SET enabled=0 WHERE id=?").run(key);
    } else if (patch.enabled === true) {
      const scope = resolveScope(repo, w.source_type, w.source_id);
      if (!scope) throw new InvalidInput(missing);
      if (w.held || !w.enabled || w.scope_digest !== scope.digest)
        baseline(repo, key, scope, nextTime(windowOf(w).end, Date.now()));
    }
    return view(repo, binding(repo, key)!);
  }).immediate();
}

// Keep the acknowledged fingerprint until a digest is committed. A second
// event can replace a pending change, or undo it entirely. Empty digest is a
// missing subject; SQL NULL pending_digest means there is nothing to deliver.
function reconcile(repo: Repository, w: Binding, scope: Scope, events: Event[] | undefined) {
  const db = repo.client;
  const touched = new Set<string>();
  if (events) {
    for (const event of events) {
      if (event.kind.startsWith("paper.")) touched.add("p:" + event.object_id);
      if (scope.radar && event.kind.startsWith("radar.")) touched.add("r:" + event.object_id);
    }
  } else {
    // A long-paused consumer can be overtaken by bounded log retention.
    for (const row of db.prepare<[string], { subject_id: string }>(
      "SELECT subject_id FROM watch_members WHERE watch_id=?",
    ).iterate(w.id)) touched.add(row.subject_id);
  }

  const lookup = db.prepare<[string, string], Member>(
    "SELECT * FROM watch_members WHERE watch_id=? AND subject_id=?",
  );
  const upsert = db.prepare(`INSERT INTO watch_members
    (watch_id,subject_id,digest,pending_digest,pending_pdf_digest,pending_review_digest)
    VALUES(?,?,'',?,?,?) ON CONFLICT(watch_id,subject_id) DO UPDATE SET
    pending_digest=excluded.pending_digest,pending_pdf_digest=excluded.pending_pdf_digest,
    pending_review_digest=excluded.pending_review_digest`);
  const revert = db.prepare(`UPDATE watch_members SET review_digest=?,pending_digest=NULL,
    pending_pdf_digest=NULL,pending_review_digest=NULL WHERE watch_id=? AND subject_id=?`);
  const discard = db.prepare("DELETE FROM watch_members WHERE watch_id=? AND subject_id=?");
  let changed = false;
  function apply(subject: string, digest: string, pdf: string | null, review: string | null) {
    const old = lookup.get(w.id, subject);
    if (!old && !digest) return;
    if (old?.pending_digest === digest && old.pending_pdf_digest === pdf &&
        old.pending_review_digest === review) return;
    if (old?.digest === digest && old.pdf_digest === pdf &&
        (old.review_digest === review || !review)) {
      if (old.pending_digest === null && old.review_digest === review) return;
      if (!digest) discard.run(w.id, subject);
      else revert.run(review, w.id, subject);
      changed ||= old.pending_digest !== null;
    } else {
      upsert.run(w.id, subject, digest, pdf, review);
      changed = true;
    }
  }
  const ids = (prefix: string) => Array.from(touched).filter(s => s.startsWith(prefix)).map(s => s.slice(2));
  visitScope(repo, scope, events ? { papers: ids("p:"), radar: ids("r:") } : undefined, m => {
    touched.delete(m.subject);
    apply(m.subject, m.digest, m.pdf, m.review);
  });
  for (const subject of touched) apply(subject, "", null, null);
  return changed;
}

// A quiet 09:00 check cannot close the day. Only a delivered digest starts
// the daily/weekly cooldown; late commits update an open window right away.
function due(w: Binding, now: number) {
  const { delivered } = windowOf(w);
  if (!delivered || w.schedule === "on_change") return true;
  const days = w.schedule === "weekly" ? 7 : 1;
  return shanghaiDay(now) >= shanghaiDay(Date.parse(delivered) + days * 86_400_000);
}

function paused(repo: Repository) {
  return repo.client.prepare("SELECT 1 FROM workspace_state WHERE jobs_paused=1").get();
}

function advance(repo: Repository, key: string, now: number) {
  const db = repo.client;
  const w = binding(repo, key);
  if (!w?.enabled || w.held || paused(repo)) return;
  const scope = resolveScope(repo, w.source_type, w.source_id);
  if (!scope || scope.digest !== w.scope_digest) {
    db.prepare("UPDATE watch_bindings SET enabled=0,paused_reason=? WHERE id=?")
      .run(scope ? "跟进范围已变化，请重新确认" : missing, key);
    return;
  }
  const cursor = highWater(repo);
  if (w.cursor === cursor || !due(w, now)) return;
  const events = db.prepare<[number, number], Event>(`SELECT kind,object_id,object_rev FROM work_events
    WHERE item_id IS NULL AND seq>? AND seq<=? ORDER BY seq LIMIT 4097`).all(w.cursor, cursor);
  const window = windowOf(w);
  const before = Boolean(window.incomplete);
  if (scope.directionId) {
    const affected = db.prepare(`SELECT 1 FROM jobs, json_each(payload_json,'$.plan.directionIds')
      WHERE jobs.id=? AND value=?`);
    for (const e of events) {
      if (e.kind === "job.settled" && affected.get(e.object_id, scope.directionId))
        window.incomplete = e.object_rev !== "succeeded";
    }
  }
  const rebuild = w.cursor < 0 || events.length > 4096 || cursor < w.cursor;
  const changed = reconcile(repo, w, scope, rebuild ? undefined : events);
  if (changed || before !== Boolean(window.incomplete)) window.end = nextTime(window.end, now);
  db.prepare(`UPDATE watch_bindings SET cursor=?,last_checked_at=?,delta_json=? WHERE id=?`)
    .run(cursor, new Date(now).toISOString(), JSON.stringify(window), key);
}

export function drainWatches(repo: Repository, nowMs = Date.now()): void {
  const db = repo.client;
  if (!repo.isOpen() || paused(repo)) return;
  const cursor = highWater(repo);
  const rows = db.prepare<[], Binding>(projection + " WHERE w.enabled=1").all();
  for (const w of rows) {
    if (w.held) continue;
    // An idle poll does not contend for a write lock. Recheck the scope even
    // without an event so a deleted view cannot silently become unfiltered.
    if ((w.cursor === cursor || !due(w, nowMs)) &&
        resolveScope(repo, w.source_type, w.source_id)?.digest === w.scope_digest) continue;
    db.transaction(() => advance(repo, w.id, nowMs)).immediate();
  }
  const cutoff = db.prepare(`SELECT seq FROM work_events WHERE item_id IS NULL
    ORDER BY seq DESC LIMIT 1 OFFSET 4096`).pluck().get() as number | undefined;
  if (!cutoff) return;
  db.transaction(() => {
    db.prepare("UPDATE watch_bindings SET cursor=-1 WHERE enabled=1 AND cursor>=0 AND cursor<?")
      .run(cutoff);
    db.prepare("DELETE FROM work_events WHERE item_id IS NULL AND seq<=?").run(cutoff);
  }).immediate();
}

function change(row: Member, en: boolean): Pick<DigestDeltaV1["items"][number], "changeType" | "reason"> {
  if (!row.pending_digest) return { changeType: "removed", reason: (en ? "No longer in scope" : "已离开跟进范围") };
  if (!row.digest) return { changeType: "added", reason: (en ? "Newly in scope" : "新进入跟进范围") };
  if (row.pending_pdf_digest && row.pdf_digest !== row.pending_pdf_digest)
    return { changeType: "pdf_ready", reason: (en ? "Local PDF available or updated" : "本地 PDF 已就绪或更新") };
  if (row.digest !== row.pending_digest) return { changeType: "field_accepted", reason: (en ? "Paper details updated" : "文献信息已更新") };
  if (row.pending_review_digest) return { changeType: "gap", reason: (en ? "Source fields need review" : "来源提供了待核对字段") };
  return { changeType: "gap", reason: (en ? "Local PDF unavailable" : "本地 PDF 暂不可用") };
}

// Read the last materialized window. No runner, polling, model or implicit
// acknowledgment; COUNTs remain exact even when the item list is capped.
export function readDelta(repo: Repository, key: string, output?: OutputContext): DigestDeltaV1 | undefined {
  const en = output?.locale === "en-US";
  const db = repo.client;
  const w = binding(repo, key);
  if (!w) return;
  const window = windowOf(w);
  const counts = db.prepare<[string], {
    addedCount: number; removedCount: number; awaitingReviewCount: number; total: number;
  }>(`SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE digest='') AS addedCount,
    COUNT(*) FILTER (WHERE pending_digest='') AS removedCount,
    COUNT(*) FILTER (WHERE pending_review_digest IS NOT NULL AND
      pending_review_digest IS NOT review_digest) AS awaitingReviewCount
    FROM watch_members WHERE ` + pending).get(key)!;
  const { addedCount, removedCount, awaitingReviewCount, total } = counts;
  const changedCount = total - addedCount - removedCount;
  const items = db.prepare<[string], Member & { subject_id: string; title: string | null }>(`
    SELECT m.*,CASE substr(m.subject_id,1,2)
      WHEN 'p:' THEN (SELECT title FROM papers WHERE id=substr(m.subject_id,3))
      ELSE (SELECT title FROM radar_items WHERE id=substr(m.subject_id,3)) END AS title
    FROM watch_members m WHERE ` + pending + " ORDER BY subject_id LIMIT 200").all(key)
    .map(row => {
      const fields = change(row, en);
      if (row.subject_id.startsWith("r:") && fields.changeType === "added")
        fields.reason = (en ? "New radar candidate, not yet in your library" : "雷达新增候选，尚未入库");
      return {
        paperId: row.subject_id.slice(2),
        ...(row.subject_id.startsWith("r:") ? { target: "triage" as const } : {}),
        title: publicText(row.title ?? (en ? "Removed paper" : "已移除文献")).slice(0, 512),
        ...fields,
      };
    });
  const gaps = [];
  if (window.incomplete) gaps.push((en ? "The last scan was interrupted. Only committed changes are shown." : "最近一次相关巡检未完整结束，结果仅含已提交内容"));
  if (items.length < total) gaps.push((en ? "Showing the first 200 changes. Totals include all changes." : "仅列出前 200 条，统计包含全部变更"));
  const summaryLines = en ? [
    total ? `${addedCount} added, ${changedCount} updated, ${removedCount} removed` : "No changes",
  ] : [
    total ? "新增 " + addedCount + " 篇，更新 " + changedCount + " 篇，移出 " + removedCount + " 篇"
      : "暂无新增或变更",
  ];
  if (awaitingReviewCount) summaryLines.push(en
    ? `Papers with fields to review: ${awaitingReviewCount}`
    : "其中 " + awaitingReviewCount + " 篇有待核对字段");
  return {
    watchId: key, windowStart: window.start, windowEnd: window.end,
    addedCount, changedCount, removedCount, awaitingReviewCount,
    gaps, partial: gaps.length > 0, summaryLines, items,
  };
}

export function consumeDelta(repo: Repository, key: string, windowEnd: string): void {
  const db = repo.client;
  db.transaction(() => {
    const w = binding(repo, key);
    if (!w?.enabled || w.held || paused(repo) || windowOf(w).end !== windowEnd ||
        resolveScope(repo, w.source_type, w.source_id)?.digest !== w.scope_digest)
      throw new InvalidInput("跟进范围或变更已更新，请刷新后重试", undefined, 409);
    const removed = db.prepare(`DELETE FROM watch_members WHERE watch_id=? AND pending_digest=''`)
      .run(key).changes;
    const accepted = db.prepare(`UPDATE watch_members SET digest=pending_digest,
      pdf_digest=pending_pdf_digest,review_digest=pending_review_digest,pending_digest=NULL,
      pending_pdf_digest=NULL,pending_review_digest=NULL WHERE ` + pending).run(key).changes;
    if (!removed && !accepted) return;
    const end = nextTime(windowEnd, Date.now());
    db.prepare("UPDATE watch_bindings SET delta_json=? WHERE id=?")
      .run(JSON.stringify({ start: windowEnd, end, delivered: end }), key);
  }).immediate();
}
