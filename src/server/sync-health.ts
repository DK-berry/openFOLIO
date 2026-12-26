import { z } from "zod";
import type { NewsCacheMeta } from "./news";
import type { getNewsSchedule } from "./news/scheduler";
import type {
  dailyState,
  PatrolConfig,
  PatrolState,
} from "./pipeline/scheduler";
import type { downloadsHealth } from "./publishers/downloads-bridge";
import type { readBackupHealth } from "./backup";
import type { ReleaseWatch } from "./deadlines/types";
import type { jobs } from "./db/schema";

// Only Zod is imported at runtime so clients can validate GET responses.
const ids = [
  "patrol",
  "news",
  "serendipity",
  "deadlines",
  "backup",
  "downloads",
] as const;
const time = z.iso.datetime().nullable();
const issue = z.object({
  target: z.string(),
  stage: z.string(),
  message: z.string(),
});
const moduleSchema = z.object({
  id: z.enum(ids),
  name: z.string(),
  enabled: z.boolean(),
  autoScheduled: z.boolean(),
  status: z.enum(["healthy", "degraded", "error", "idle"]),
  scheduleLabel: z.string(),
  lastAttemptAt: time,
  lastSuccessAt: time,
  nextScheduledAt: time,
  lastTrigger: z.enum(["auto", "manual"]).nullable(),
  summary: z.string(),
  issues: z.array(issue).max(5),
});
export const SyncHealthSchema = z.object({
  checkedAt: z.iso.datetime(),
  overall: z.enum(["healthy", "degraded", "error"]),
  modules: z
    .array(moduleSchema)
    .length(ids.length)
    .refine((list) => new Set(list.map((m) => m.id)).size === ids.length),
});
export type SyncHealth = z.infer<typeof SyncHealthSchema>;
type Daily = ReturnType<typeof dailyState>;
type Job = typeof jobs.$inferSelect;
type Snapshot = {
  scheduling: boolean;
  patrol: PatrolConfig;
  patrolState?: PatrolState | null;
  job?: Job;
  successAt?: string;
  nextPatrol: string | null;
  tickFailure?: string;
  news?: NewsCacheMeta;
  schedule: ReturnType<typeof getNewsSchedule>;
  serendipity: Daily;
  paperAt?: string;
  deadlines: Daily;
  releases: Daily;
  dailyNetworkDeferred?: {
    deferredReason: "network_offline";
    deferredAt: string;
    nextRetryAt: string;
  } | null;
  manual?: { at: string; failed: number };
  watches: { id: string; watch: ReleaseWatch }[];
  backup: Awaited<ReturnType<typeof readBackupHealth>> | null;
  downloads: ReturnType<typeof downloadsHealth>;
};
type Module = z.infer<typeof moduleSchema>;
function fault(target: string, stage: string, message: string) {
  // Use controlled labels and messages. Never return raw provider errors, URLs or file paths.
  const safe =
    /^[\p{L}\d .&:+_-]{1,48}$/u.test(target) &&
    !/sk-|token|secret|key|bearer/i.test(target);
  return { target: safe ? target : "来源", stage, message };
}
const latest = (...dates: (string | null | undefined)[]) =>
  dates.filter(Boolean).sort().at(-1) ?? null;
function nextDay(now: number, time: string) {
  const day = new Date(now + 8 * 3600000).toISOString().slice(0, 10);
  const at = Date.parse(day + "T" + time + ":00+08:00");
  return new Date(at > now ? at : at + 86400000).toISOString();
}

export function aggregateSyncHealth(s: Snapshot, now = Date.now()): SyncHealth {
  const modules: Module[] = [];
  function add(
    m: Omit<Module, "status" | "autoScheduled"> & {
      broken?: boolean;
      partial?: boolean;
    },
  ) {
    const { broken, partial, ...fields } = m;
    const autoScheduled = m.enabled && s.scheduling;
    const status = !m.enabled
      ? "idle"
      : broken
        ? "error"
        : partial || m.issues.length
          ? "degraded"
          : m.lastSuccessAt
            ? "healthy"
            : "idle";
    modules.push({
      ...fields,
      autoScheduled,
      status,
      nextScheduledAt: autoScheduled ? m.nextScheduledAt : null,
      issues: m.issues.slice(0, 5),
    });
  }
  const {
    patrol,
    patrolState,
    job,
    news,
    schedule,
    serendipity,
    deadlines,
    releases,
    backup,
    downloads,
  } = s;
  const p = job?.payload;
  const failures =
    z.array(z.object({ abbr: z.string() })).safeParse(p?.failedVenues).data ??
    [];
  const patrolIssues = failures
    .slice(0, 5)
    .map((f) => fault(f.abbr, "fetch", "来源采集未完成"));
  const pending = z.object({
    remainingVenues: z.number().optional(),
    remainingScores: z.number().optional(),
  }).safeParse(p?.progress).data;
  if (pending?.remainingScores && (p?.partial || job?.status === "failed"))
    patrolIssues.push(fault("文献评分", "score", pending.remainingScores + " 篇待补评分"));
  else if (Number(p?.llmFailedBatches) > 0)
    patrolIssues.push(
      fault("文献评分", "score", p?.llmFailedBatches + " 个批次使用备用评分"),
    );
  const tickFailed = !!s.tickFailure && s.tickFailure > (job?.createdAt ?? "");
  const deferredAt = patrolState?.deferredAt ?? null;
  const jobIsActive = job?.status === "pending" || job?.status === "running";
  const deferredOffline =
    !jobIsActive &&
    patrolState?.deferredReason === "network_offline" &&
    (!s.successAt || !deferredAt || deferredAt > s.successAt);
  const jobNetworkAborted =
    job?.status === "failed" &&
    (Boolean(p?.abortedNetwork) ||
      p?.failureKind === "aborted_network" ||
      p?.failureKind === "majority_failed" ||
      p?.failureKind === "zero_scanned_failed" ||
      patrolState?.deferredReason === "aborted_network" ||
      patrolState?.deferredReason === "majority_failed");
  const waitingAutoCatchup =
    !jobIsActive &&
    Boolean(patrolState?.nextRetryAt) &&
    (deferredOffline || jobNetworkAborted || patrolState?.lastJobId === job?.id);

  if (tickFailed) {
    patrolIssues.unshift(fault("巡检", "schedule", "巡检未能启动"));
  } else if (deferredOffline) {
    patrolIssues.unshift(
      fault("巡检", "network", "因休眠或断网暂缓，联网后将自动补跑"),
    );
  } else if (jobNetworkAborted && waitingAutoCatchup) {
    patrolIssues.unshift(
      fault("巡检", "network", "因休眠或断网中断，稍后将自动补跑"),
    );
  } else if (job?.status === "failed") {
    patrolIssues.unshift(
      fault(
        "巡检",
        "fetch",
        jobNetworkAborted ? "大面积来源失败，自动补跑次数已用尽" : "巡检失败",
      ),
    );
  }
  const times = [...patrol.times].sort();
  const enabled = patrol.enabled && !!times.length;
  const retryNext =
    waitingAutoCatchup && patrolState?.nextRetryAt
      ? patrolState.nextRetryAt
      : null;
  add({
    id: "patrol",
    name: "日常文献巡检",
    enabled,
    scheduleLabel: "每日 " + times.join(" / "),
    lastAttemptAt: latest(job?.createdAt, s.tickFailure, deferredAt),
    lastSuccessAt: s.successAt ?? null,
    nextScheduledAt:
      retryNext && (!s.nextPatrol || retryNext < s.nextPatrol)
        ? retryNext
        : s.nextPatrol,
    lastTrigger:
      tickFailed || deferredOffline
        ? "auto"
        : p?.trigger === "auto" || p?.trigger === "manual"
          ? p.trigger
          : null,
    broken: tickFailed || (job?.status === "failed" && !waitingAutoCatchup),
    partial: Boolean(p?.partial) || waitingAutoCatchup || deferredOffline,
    summary: tickFailed
      ? "定时巡检未启动"
      : deferredOffline
        ? "因休眠/断网暂缓，等待自动补跑"
        : jobNetworkAborted && waitingAutoCatchup
          ? "因休眠/断网中断，等待自动补跑"
          : job?.status === "succeeded" && p?.partial
            ? `部分完成，待补 ${pending?.remainingVenues ?? failures.length} 个来源、${pending?.remainingScores ?? 0} 篇评分` +
              (waitingAutoCatchup ? "，等待自动补跑" : "")
          : job?.status === "succeeded"
            ? "上次新增 " +
              Number(p?.inserted ?? 0) +
              " 篇，" +
              failures.length +
              " 个来源失败"
            : job?.status === "failed"
              ? jobNetworkAborted
                ? "大面积来源失败，请联网后重试"
                : "巡检未完成"
              : job
                ? "巡检进行中"
                : "尚无巡检记录",
    issues: patrolIssues,
  });
  const failed = news?.failedSources ?? [];
  const empty =
    news?.sourceStats?.filter((stat) => !stat.failed && !stat.parsedCount) ??
    [];
  add({
    id: "news",
    name: "学术热点新闻",
    enabled: schedule.enabled,
    scheduleLabel: "每日 " + schedule.slots.join(" / "),
    lastAttemptAt: news?.lastCheckedAt ?? schedule.lastSlotRunAt,
    lastSuccessAt: news?.lastSuccessAt ?? schedule.lastSlotRunAt,
    lastTrigger: news?.lastTrigger ?? (schedule.lastSlotRunAt ? "auto" : null),
    nextScheduledAt: schedule.nextSlotAt,
    broken: news?.successful === false,
    partial: !!news?.staleReason,
    summary:
      news?.successful === false
        ? "本次未取得可发布的新闻"
        : news?.staleReason
          ? "暂无新入选文章"
          : news
            ? failed.length +
              " 个来源失败，" +
              empty.length +
              " 个来源未解析到文章"
            : "尚未刷新",
    issues: [
      ...failed.map((name) => fault(name, "fetch", "新闻源请求失败")),
      ...empty.map((stat) =>
        fault(
          stat.sourceKey,
          "parse",
          stat.rawCount ? "未解析到有效文章" : "来源返回空列表",
        ),
      ),
    ],
  });
  const dailyIssues = (state: Daily, name: string) => {
    const expired = state?.leaseUntil && Date.parse(state.leaseUntil) <= now;
    return state?.lastError || expired
      ? [fault(name, "schedule", expired ? "任务租约已过期" : "本次同步未完成")]
      : [];
  };
  const paperAt = latest(s.paperAt, serendipity?.lastSuccessAt);
  add({
    id: "serendipity",
    name: "每日破茧一文",
    enabled: true,
    scheduleLabel: "每日 06:00",
    lastAttemptAt: latest(serendipity?.lastAttemptAt, s.paperAt),
    lastSuccessAt: paperAt,
    lastTrigger:
      s.paperAt && s.paperAt > (serendipity?.lastAttemptAt ?? "")
        ? "manual"
        : (serendipity?.trigger ?? null),
    nextScheduledAt: serendipity?.nextRetryAt ?? nextDay(now, "06:00"),
    broken: serendipity?.status === "error",
    summary: serendipity?.lastError
      ? "生成失败"
      : paperAt
        ? "已生成破茧一文"
        : "等待生成",
    issues: dailyIssues(serendipity, "每日破茧"),
  });
  const watched = s.watches.filter((row) => row.watch.enabled);
  const errors = watched.filter((row) => row.watch.status === "error");
  const deferred = watched.reduce(
    (n, row) => n + (row.watch.deferredCount ?? 0),
    0,
  );
  const lastManual = latest(
    s.manual?.at,
    ...watched.map((row) =>
      row.watch.lastTrigger === "manual" ? row.watch.lastCheckedAt : null,
    ),
  );
  const lastAttempt = latest(
    lastManual,
    deadlines?.lastAttemptAt,
    releases?.lastAttemptAt,
  );
  const retry = [
    deadlines?.nextRetryAt,
    releases?.nextRetryAt,
    s.dailyNetworkDeferred?.nextRetryAt,
  ]
    .filter(Boolean)
    .sort()[0];
  const issues = errors.map(({ id, watch }) =>
    fault(id, watch.errorStage ?? "fetch", "公开论文检查失败"),
  );
  if (s.dailyNetworkDeferred)
    issues.unshift(fault("截稿/放榜", "network", "因休眠或断网暂缓，联网后将自动补跑"));
  if (s.manual?.failed && s.manual.at > (deadlines?.lastAttemptAt ?? ""))
    issues.push(fault("日历", "fetch", "手动同步未完成"));
  issues.push(
    ...dailyIssues(deadlines, "日历"),
    ...dailyIssues(releases, "放榜"),
  );
  if (deferred)
    issues.push(fault("待推送论文", "import", deferred + " 篇等待后续推送"));
  add({
    id: "deadlines",
    name: "截稿与放榜监控",
    enabled,
    scheduleLabel: "每日 " + (times[0] ?? "未设定"),
    lastAttemptAt: latest(lastAttempt, s.dailyNetworkDeferred?.deferredAt),
    lastSuccessAt: latest(
      deadlines?.lastSuccessAt,
      releases?.lastSuccessAt,
      s.manual?.failed ? null : s.manual?.at,
      ...watched.map((row) => row.watch.lastSyncedAt),
    ),
    nextScheduledAt: retry ?? (times[0] ? nextDay(now, times[0]) : null),
    lastTrigger: !lastAttempt
      ? s.dailyNetworkDeferred
        ? "auto"
        : null
      : lastManual === lastAttempt
        ? "manual"
        : "auto",
    broken: deadlines?.status === "error" && releases?.status === "error",
    summary: s.dailyNetworkDeferred
      ? "因休眠/断网暂缓，等待自动补跑"
      : lastAttempt
        ? errors.length + " 个放榜目标失败，" + deferred + " 篇待推送"
        : "等待同步",
    issues,
  });
  const lastRun = backup?.recentRuns[0];
  const unavailable = backup === null || !!backup.lastError;
  add({
    id: "backup",
    name: "自动备份",
    enabled: backup?.autoEnabled ?? true,
    scheduleLabel: "每 " + (backup?.intervalHours ?? 24) + " 小时",
    lastAttemptAt: latest(lastRun?.at, backup?.lastAutoAttemptAt),
    lastSuccessAt: backup?.lastBackupAt ?? null,
    nextScheduledAt: backup?.nextDueAt ?? null,
    lastTrigger:
      backup?.lastAutoAttemptAt &&
      backup.lastAutoAttemptAt > (lastRun?.at ?? "")
        ? "auto"
        : (lastRun?.trigger ?? null),
    broken: unavailable,
    summary: unavailable
      ? "备份不可用"
      : backup?.lastBackupAt
        ? "本地快照已生成"
        : "暂无备份记录",
    issues: unavailable
      ? [
          fault(
            "备份目录",
            "backup",
            backup?.skipReason?.includes("挂载")
              ? "备份目录不可用，请检查挂载"
              : "请检查备份设置与磁盘状态",
          ),
        ]
      : [],
  });
  add({
    id: "downloads",
    name: "下载目录监听",
    enabled: downloads.enabled,
    scheduleLabel: "实时监听 + 15 分钟兜底",
    lastAttemptAt: downloads.lastAttemptAt,
    lastSuccessAt: downloads.lastScanAt,
    nextScheduledAt: downloads.nextScheduledAt ?? null,
    lastTrigger: downloads.lastTrigger,
    summary: downloads.watching
      ? "下载目录监听中"
      : downloads.reconnectAttempts
        ? "等待第 " + downloads.reconnectAttempts + " 次重连"
        : "未监听",
    issues: downloads.lastError
      ? [fault("下载目录", "watch", downloads.lastError)]
      : downloads.enabled && s.scheduling && !downloads.watching
        ? [fault("下载目录", "watch", "监听未启动")]
        : [],
  });
  return SyncHealthSchema.parse({
    checkedAt: new Date(now).toISOString(),
    modules,
    overall: modules.some((m) => m.status === "error")
      ? "error"
      : modules.some((m) => m.status === "degraded")
        ? "degraded"
        : "healthy",
  });
}
