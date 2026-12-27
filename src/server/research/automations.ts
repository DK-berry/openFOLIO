import { syncText } from "@/i18n/server/sync";
import { requestLocale, outputContext } from "@/i18n/server/request";
import { formatFor } from "@/i18n/core/format";
import { onResume, onStop, stopping, track } from "../lifecycle";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  customRule,
  observationTemplate,
  rulePatch,
} from "@/shared/research-tasks";
import {
  getPatrolConfig,
  getPatrolStatus,
  dailyState,
  triggerPatrol,
  updatePatrolConfig,
  runScheduledPatrolTick,
  runDeadlineTick,
} from "../pipeline/scheduler";
import {
  getNewsSchedule,
  updateNewsSchedule,
  runNewsTick,
  runSerendipityTick,
} from "../news/scheduler";
import { shanghaiDay, type Repository } from "../db";
import { createTask } from "./tasks";
import { createArtifact } from "../synthesis/artifacts";
import { body, endpoint, getId, InvalidInput, type Context } from "../v7-http";

type Condition = z.infer<typeof observationTemplate>;
type Rule = {
  id: string;
  kind: string;
  enabled: boolean;
  times: string[];
  weekday?: number;
  condition?: Condition;
};
export function rules(repo: Repository) {
  const patrol = getPatrolConfig(repo),
    news = getNewsSchedule(repo);
  const items: Rule[] = [
    {
      id: "patrol",
      kind: "patrol",
      enabled: patrol.enabled,
      times: patrol.times,
    },
    {
      id: "news_schedule",
      kind: "news_schedule",
      enabled: news.enabled,
      times: news.slots,
    },
    {
      id: "release_watch",
      kind: "release_watch",
      enabled: patrol.enabled,
      times: patrol.times,
    },
    {
      id: "weekly_digest",
      kind: "weekly_digest",
      enabled: false,
      times: ["17:00"],
      weekday: 5,
    },
  ];
  const saved = repo.client
    .prepare("SELECT * FROM research_automations")
    .all() as {
    id: string;
    kind: string;
    enabled: number;
    schedule_json: string;
    condition_json: string;
  }[];
  for (const row of saved) {
    const item = {
      id: row.id,
      kind: row.kind,
      enabled: !!row.enabled,
      ...JSON.parse(row.schedule_json),
      condition: JSON.parse(row.condition_json),
    };
    const idx = items.findIndex((v) => v.id === row.id);
    if (idx < 0) items.push(item);
    else items[idx] = item;
  }
  return items;
}
function persist(repo: Repository, r: Rule) {
  repo.client
    .prepare(
      `INSERT INTO research_automations(id,kind,enabled,schedule_json,condition_json,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,schedule_json=excluded.schedule_json,revision=revision+1,updated_at=excluded.updated_at`,
    )
    .run(
      r.id,
      r.kind,
      Number(r.enabled),
      JSON.stringify({ times: r.times, weekday: r.weekday }),
      JSON.stringify(r.condition ?? null),
      new Date().toISOString(),
    );
}
export function overview(repo: Repository, locale = requestLocale()) {
  const t = syncText(locale);
  const format = formatFor(locale);
  const last = repo.client.prepare(
    "SELECT started_at AS at,summary,status,lease_until AS lease FROM automation_runs WHERE rule_id=? ORDER BY started_at DESC,rowid DESC LIMIT 1",
  );
  const patrol = getPatrolStatus(repo, Date.now(), locale),
    releases = dailyState(repo, "releases");
  return rules(repo).map((r) => {
    const run = last.get(r.id) as
      | { at: string; summary: string; status: string; lease: number }
      | undefined;
    const since =
      r.id === "patrol"
        ? patrol.lastPatrolAt
        : r.id === "news_schedule"
          ? getNewsSchedule(repo).lastSlotRunAt
          : r.id === "release_watch"
            ? releases?.lastAttemptAt
            : null;
    const nativeSummary =
      r.id === "patrol"
        ? patrol.lastSummary
        : r.id === "news_schedule" && since
          ? t("news")
          : r.id === "release_watch" && releases
            ? {
                running: t("running"),
                succeeded: t("succeeded"),
                partial: t("partial"),
                error: t("error"),
                idle: null,
              }[releases.status]
            : null;
    const nativeBusy =
      r.id === "patrol"
        ? !!patrol.activeJob
        : r.id === "release_watch" &&
          releases?.status === "running" &&
          Date.parse(releases.leaseUntil ?? "") > Date.now();
    const lastRunAt = [since ?? "", run?.at ?? ""].sort().at(-1) || null;
    return {
      ...r,
      scheduleText:
        (r.weekday != null
          ? t("weekly", {
              day:
                locale === "en-US"
                  ? format.date(Date.UTC(2023, 0, 1 + r.weekday), {
                      weekday: "long",
                    })
                  : "日一二三四五六"[r.weekday],
            })
          : t("daily")) +
        " " +
        (locale === "en-US" ? format.list(r.times) : r.times.join("、")),
      lastRunAt,
      lastStatus:
        since && since >= (run?.at ?? "")
          ? r.id === "release_watch"
            ? releases?.status
            : r.id === "news_schedule"
              ? "succeeded"
              : undefined
          : run?.status,
      lastSummary:
        since && since >= (run?.at ?? "")
          ? nativeSummary
          : (run?.summary ?? null),
      running:
        nativeBusy || (run?.status === "running" && run.lease > Date.now()),
    };
  });
}
export const list = (r?: Request) =>
  endpoint((repo) => ({ items: overview(repo, requestLocale(r)) }));
export const create = (r: Request) =>
  endpoint(async (repo) => {
    const v = await body(r, customRule);
    if (
      v.condition.kind === "direction_score" &&
      !repo.getDirection(v.condition.directionId)
    )
      throw new InvalidInput("研究方向不存在");
    const rule = {
      id: randomUUID(),
      kind: v.condition.kind,
      condition: v.condition,
      enabled: v.enabled,
      ...v.schedule,
    };
    persist(repo, rule);
    return overview(repo, requestLocale(r)).find((i) => i.id === rule.id);
  }, 201);
export const update = (r: Request, c: Context) =>
  endpoint(async (repo) => {
    const id = await getId(c),
      v = await body(r, rulePatch);
    const existing = rules(repo).find((item) => item.id === id);
    if (!existing) return;
    const times = [...new Set(v.times ?? v.slots ?? existing.times)].sort(),
      enabled = v.enabled ?? existing.enabled;
    if (
      (times.length > 6 && id !== "news_schedule") ||
      (v.weekday != null && id !== "weekly_digest" && !existing.condition)
    )
      throw new InvalidInput("调度时间无效");
    if (id === "patrol") updatePatrolConfig(repo, { times, enabled });
    else if (id === "news_schedule")
      updateNewsSchedule(repo, { slots: times, enabled });
    else
      persist(repo, {
        ...existing,
        enabled,
        times,
        weekday: v.weekday ?? existing.weekday,
      });
    return overview(repo, requestLocale(r)).find((i) => i.id === id);
  });
function observe(
  repo: Repository,
  rule: Rule,
  now: number,
  t: ReturnType<typeof syncText>,
) {
  const db = repo.client,
    condition = observationTemplate.parse(rule.condition);
  const filter =
    condition.kind === "direction_score"
      ? "e.score>=? AND EXISTS(SELECT 1 FROM json_each(e.direction_ids_json) WHERE value=?)"
      : "EXISTS(SELECT 1 FROM json_each(e.scholar_ids_json) j JOIN scholars s ON j.value=s.id WHERE s.followed_at IS NOT NULL AND (? IS NULL OR s.id=?))";
  const args =
    condition.kind === "direction_score"
      ? [condition.minScore, condition.directionId]
      : [condition.scholarId ?? null, condition.scholarId ?? null];
  const items = db
    .prepare(
      `SELECT i.id,i.title,p.id AS paperId FROM radar_entries e JOIN radar_items i ON i.id=e.radar_item_id LEFT JOIN papers p ON p.radar_item_id=i.id WHERE e.stream='latest' AND e.day>=? AND i.triage_status!='dismissed' AND ` +
        filter +
        " ORDER BY e.score DESC LIMIT 100",
    )
    .all(shanghaiDay(now - 7 * 86400000), ...args) as {
    id: string;
    title: string;
    paperId: string | null;
  }[];
  return db
    .transaction(() => {
      let count = 0;
      for (const item of items) {
        if (
          !db
            .prepare(
              "INSERT OR IGNORE INTO automation_receipts VALUES(?,?,'1','task')",
            )
            .run(rule.id, item.id).changes
        )
          continue;
        if (
          item.paperId &&
          db
            .prepare(
              "SELECT 1 FROM research_tasks WHERE paper_id=? AND status='open'",
            )
            .get(item.paperId)
        )
          continue;
        createTask(repo, {
          kind: "reading",
          paperId: item.paperId,
          radarItemId: item.id,
          title: item.title.slice(0, 300),
          note: t("note", { id: item.id }),
        });
        count++;
      }
      return { summary: t("added", { total: count }) };
    })
    .immediate();
}
function digest(
  repo: Repository,
  id: string,
  now: number,
  t: ReturnType<typeof syncText>,
) {
  const papers = repo.client
    .prepare(
      "SELECT id,title,brief_md AS brief FROM papers WHERE created_at>=? AND created_at<=? ORDER BY importance DESC,created_at DESC LIMIT 20",
    )
    .all(
      new Date(now - 7 * 86400000).toISOString(),
      new Date(now).toISOString(),
    ) as {
    id: string;
    title: string;
    brief: string | null;
  }[];
  const summary = t("digest", { total: papers.length });
  const artifact = createArtifact(
    repo,
    {
      kind: "weekly_digest",
      title: t("title", { date: shanghaiDay(now) }),
      summary,
      markdown:
        summary +
        "\n\n" +
        papers
          .map(
            (p) =>
              "### " +
              p.title +
              "\n\n" +
              (p.brief?.slice(0, 1500) ?? t("unread")),
          )
          .join("\n\n"),
      paperIds: papers.map((p) => p.id),
    },
    { automationRunId: id },
  );
  return { artifactId: artifact.id, summary };
}
export async function executeRule(
  repo: Repository,
  rule: Rule,
  slot?: string,
  now = Date.now(),
  output = outputContext(),
) {
  const t = syncText(output.locale);
  const db = repo.client,
    id = randomUUID(),
    at = new Date(now).toISOString();
  const claim = db
    .transaction(() => {
      db.prepare(
        "UPDATE automation_runs SET status='interrupted',ended_at=? WHERE status='running' AND lease_until<=?",
      ).run(at, now);
      if (
        db
          .prepare(
            "SELECT 1 FROM automation_runs WHERE rule_id=? AND status='running'",
          )
          .get(rule.id)
      )
        return false;
      return !!db
        .prepare(
          "INSERT OR IGNORE INTO automation_runs(id,rule_id,slot_key,trigger,status,started_at,lease_until) VALUES(?,?,?,?,'running',?,?)",
        )
        .run(
          id,
          rule.id,
          slot ?? id,
          slot ? "scheduled" : "manual",
          at,
          now + 15 * 60000,
        ).changes;
    })
    .immediate();
  if (!claim) return;
  let result: { summary: string; jobId?: string; artifactId?: string };
  try {
    if (rule.id === "patrol")
      result = { jobId: triggerPatrol(repo, now).jobId, summary: t("queued") };
    else if (rule.id === "news_schedule") {
      const news = await (await import("../news")).refreshNewsBatch(repo);
      result = {
        summary: t("newsCount", { total: news.response.items.length }),
      };
    } else if (rule.id === "release_watch") {
      const data = await (
        await import("../deadlines/release-watcher")
      ).checkReleases(repo, { trigger: "manual" }, now);
      result = {
        summary: t("releaseCount", { total: data?.items.length ?? 0 }),
      };
    } else if (rule.id === "weekly_digest") result = digest(repo, id, now, t);
    else result = observe(repo, rule, now, t);
    db.prepare(
      "UPDATE automation_runs SET status='succeeded',ended_at=?,summary=?,job_id=?,artifact_id=? WHERE id=?",
    ).run(
      new Date().toISOString(),
      result.summary,
      result.jobId ?? null,
      result.artifactId ?? null,
      id,
    );
    return { ok: true, ...result };
  } catch {
    db.prepare(
      "UPDATE automation_runs SET status='failed',ended_at=?,summary=? WHERE id=?",
    ).run(new Date().toISOString(), t("unfinished"), id);
    throw new InvalidInput(t("unfinished"), undefined, 503);
  }
}
export const run = (request: Request, c: Context) =>
  endpoint(async (repo) => {
    const output = outputContext(request);
    const id = await getId(c),
      rule = rules(repo).find((v) => v.id === id);
    if (!rule) return;
    const result = await executeRule(repo, rule, undefined, Date.now(), output);
    if (!result)
      throw new InvalidInput(syncText(output.locale)("busy"), undefined, 409);
    return result;
  });
export async function automationTick(repo: Repository, now = Date.now()) {
  if (
    !repo.isOpen() ||
    repo.client
      .prepare("SELECT 1 FROM workspace_state WHERE jobs_paused=1")
      .get()
  )
    return;
  const current = rules(repo),
    clock = new Date(now + 8 * 3600000);
  const release = current.find((r) => r.id === "release_watch");
  // Delegate to existing slot ledgers. All wake paths use this same entry point.
  const tasks: Promise<unknown>[] = [
    runScheduledPatrolTick(repo, now),
    runDeadlineTick(repo, now, { release }),
    runNewsTick(repo, now),
    runSerendipityTick(repo, now),
  ];
  for (const rule of current) {
    if (
      !rule.enabled ||
      (!rule.condition && rule.kind !== "weekly_digest") ||
      (rule.weekday !== undefined && rule.weekday !== clock.getUTCDay())
    )
      continue;
    const due = rule.times.findLast(
      (t) => t <= clock.toISOString().slice(11, 16),
    );
    if (due)
      tasks.push(executeRule(repo, rule, shanghaiDay(now) + "-" + due, now));
  }
  const settled = await Promise.allSettled(tasks);
  if (settled.some((t) => t.status === "rejected"))
    console.warn("部分观察规则未完成");
}
const runtime = globalThis as typeof globalThis & {
  folioAutomationClocks?: WeakSet<Repository>;
};

export function startAutomations(repo: Repository) {
  const clocks = (runtime.folioAutomationClocks ??= new WeakSet());
  if (stopping() || clocks.has(repo)) return;
  clocks.add(repo);
  let busy = false;
  const stop = () => {
    clearInterval(timer);
    unsubscribe();
    clocks.delete(repo);
    unregister();
  };
  const tick = () => {
    if (stopping() || !repo.isOpen()) return stop();
    if (busy) return;
    busy = true;
    void track(automationTick(repo))
      .catch(() => console.warn("调度暂时不可用"))
      .finally(() => {
        busy = false;
      });
  };
  const timer = setInterval(tick, 60000).unref();
  const unregister = onStop(stop, repo.client);
  const unsubscribe = onResume(tick);
  tick();
}

export const remove = (_: Request, c: Context) =>
  endpoint(async (repo) => {
    const id = await getId(c);
    if (
      ["patrol", "release_watch", "weekly_digest", "news_schedule"].includes(id)
    )
      throw new InvalidInput("内置规则只能停用");
    return repo.client
      .transaction(() => {
        if (
          !repo.client
            .prepare(
              "DELETE FROM research_automations WHERE id=? AND kind IN ('direction_score','scholar_publication')",
            )
            .run(id).changes
        )
          return;
        repo.client
          .prepare("DELETE FROM automation_receipts WHERE rule_id=?")
          .run(id);
        return { ok: true };
      })
      .immediate();
  });
