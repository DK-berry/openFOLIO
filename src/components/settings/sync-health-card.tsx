"use client";

import { useEffect, useRef, useState } from "react";
import { Activity, RefreshCw } from "lucide-react";
import { SyncHealthSchema, type SyncHealth } from "@/server/sync-health";
import { useLocale } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
import type { Locale } from "@/i18n/core/locale";
import { useResource } from "@/components/api";
import styles from "./sync-health-card.module.css";

const SHANGHAI_OFFSET_MS = 8 * 3_600_000;
const DAY_MS = 86_400_000;

const SHANGHAI_TIME_FMT = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

const SHANGHAI_MONTH_DAY_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  month: "2-digit",
  day: "2-digit",
});

export const OVERALL_STATUS_LABELS: Record<SyncHealth["overall"], string> = {
  healthy: "运行正常",
  degraded: "部分降级",
  error: "存在异常",
};

const OVERALL_STATUS_LABELS_EN: Record<SyncHealth["overall"], string> = {
  healthy: "Healthy",
  degraded: "Degraded",
  error: "Attention needed",
};

export const MODULE_STATUS_LABELS: Record<
  SyncHealth["modules"][number]["status"],
  string
> = {
  healthy: "正常",
  degraded: "降级",
  error: "异常",
  idle: "空闲",
};

const MODULE_STATUS_LABELS_EN: Record<
  SyncHealth["modules"][number]["status"],
  string
> = {
  healthy: "Healthy",
  degraded: "Degraded",
  error: "Error",
  idle: "Idle",
};

const ISSUE_STAGE_LABELS: Record<string, string> = {
  index: "索引拉取",
  primary: "主源查询",
  fallback: "备源查询",
  fetch: "来源拉取",
  parse: "数据解析",
  score: "相关性评分",
  import: "入库写入",
  schedule: "调度执行",
  network: "网络检测",
  backup: "备份快照",
  watch: "目录监听",
};

const ISSUE_STAGE_LABELS_EN: Record<string, string> = {
  index: "Index fetch",
  primary: "Primary source",
  fallback: "Fallback source",
  fetch: "Source fetch",
  parse: "Parsing",
  score: "Relevance scoring",
  import: "Import",
  schedule: "Scheduler",
  network: "Network check",
  backup: "Backup snapshot",
  watch: "Folder watch",
};

export function formatOverallStatus(
  overall: SyncHealth["overall"],
  locale: Locale = "zh-CN",
): string {
  return locale === "en-US"
    ? OVERALL_STATUS_LABELS_EN[overall]
    : OVERALL_STATUS_LABELS[overall];
}

export function formatModuleStatus(
  status: SyncHealth["modules"][number]["status"],
  locale: Locale = "zh-CN",
): string {
  return locale === "en-US"
    ? MODULE_STATUS_LABELS_EN[status]
    : MODULE_STATUS_LABELS[status];
}

export function formatIssueStage(
  stage: string,
  locale: Locale = "zh-CN",
): string {
  const map = locale === "en-US" ? ISSUE_STAGE_LABELS_EN : ISSUE_STAGE_LABELS;
  return map[stage] ?? stage;
}

export function formatTriggerLabel(
  trigger: SyncHealth["modules"][number]["lastTrigger"],
  locale: Locale = "zh-CN",
): string | null {
  if (trigger === "auto") return locale === "en-US" ? "Auto" : "自动";
  if (trigger === "manual") return locale === "en-US" ? "Manual" : "手动";
  return null;
}

function shanghaiDayKey(ts: number): string {
  return new Date(ts + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10);
}

export function formatSyncTimestamp(
  iso: string | null,
  now = Date.now(),
  options?: { includeTodayPrefix?: boolean; locale?: Locale },
): string {
  if (!iso) return "—";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "—";

  const en = options?.locale === "en-US";
  const time = SHANGHAI_TIME_FMT.format(new Date(ts));
  const targetDay = shanghaiDayKey(ts);
  const today = shanghaiDayKey(now);
  const yesterday = shanghaiDayKey(now - DAY_MS);
  const tomorrow = shanghaiDayKey(now + DAY_MS);

  if (targetDay === today) {
    return options?.includeTodayPrefix
      ? `${en ? "Today" : "今日"} ${time}`
      : time;
  }
  if (targetDay === yesterday) {
    return `${en ? "Yesterday" : "昨日"} ${time}`;
  }
  if (targetDay === tomorrow) {
    return `${en ? "Tomorrow" : "明日"} ${time}`;
  }
  return `${SHANGHAI_MONTH_DAY_FMT.format(new Date(ts))} ${time}`;
}

export function formatSyncIssueLine(
  issue: SyncHealth["modules"][number]["issues"][number],
  locale: Locale = "zh-CN",
): string {
  return `${issue.target} · ${formatIssueStage(issue.stage, locale)} · ${issue.message}`;
}

const MODULE_NAMES_EN: Record<SyncHealth["modules"][number]["id"], string> = {
  patrol: "Daily Paper Patrol",
  news: "Academic Pulse News",
  serendipity: "Daily Serendipity Pick",
  deadlines: "Deadlines & Release Watch",
  backup: "Auto Backup",
  downloads: "Downloads Folder Watch",
};

function localizeSyncSchedule(raw: string, locale: Locale): string {
  if (locale !== "en-US") return raw;
  if (raw === "实时监听 + 15 分钟兜底") return "Live watch + 15m fallback";
  const daily = /^每日\s+(.+)$/.exec(raw);
  if (daily) {
    const times = daily[1] === "未设定" ? "Not set" : daily[1];
    return `Daily ${times} (UTC+8)`;
  }
  const every = /^每\s+(\d+)\s+小时$/.exec(raw);
  if (every) return `Every ${every[1]}h`;
  return raw;
}

function localizeSyncSummary(raw: string, locale: Locale): string {
  if (locale !== "en-US") return raw;
  const exact: Record<string, string> = {
    定时巡检未启动: "Scheduled patrol did not start",
    "因休眠/断网暂缓，等待自动补跑": "Deferred offline; auto catch-up pending",
    "因休眠/断网中断，等待自动补跑": "Interrupted offline; auto catch-up pending",
    "大面积来源失败，请联网后重试": "Widespread source failures; reconnect to retry",
    巡检未完成: "Patrol incomplete",
    巡检进行中: "Patrol running",
    尚无巡检记录: "No patrol runs yet",
    本次未取得可发布的新闻: "No publishable news fetched",
    暂无新入选文章: "No newly selected articles",
    尚未刷新: "Not refreshed yet",
    生成失败: "Generation failed",
    已生成破茧一文: "Daily pick ready",
    等待生成: "Waiting to generate",
    等待同步: "Waiting to sync",
    备份不可用: "Backup unavailable",
    本地快照已生成: "Local snapshot ready",
    暂无备份记录: "No backups yet",
    下载目录监听中: "Watching Downloads folder",
    未监听: "Not watching",
  };
  if (exact[raw]) return exact[raw];
  let m = /^部分完成，待补\s+(\d+)\s+个来源、(\d+)\s+篇评分(，等待自动补跑)?$/.exec(raw);
  if (m) {
    return `Partial: ${m[1]} sources, ${m[2]} scores pending${m[3] ? " (auto catch-up pending)" : ""}`;
  }
  m = /^上次新增\s+(\d+)\s+篇，(\d+)\s+个来源失败$/.exec(raw);
  if (m) return `${m[1]} new papers, ${m[2]} failed sources`;
  m = /^(\d+)\s+个来源失败，(\d+)\s+个来源未解析到文章$/.exec(raw);
  if (m) return `${m[1]} failed sources, ${m[2]} empty sources`;
  m = /^(\d+)\s+个放榜目标失败，(\d+)\s+篇待推送$/.exec(raw);
  if (m) return `${m[1]} watch failures, ${m[2]} deferred papers`;
  m = /^等待第\s+(\d+)\s+次重连$/.exec(raw);
  if (m) return `Waiting for reconnect #${m[1]}`;
  return raw;
}

function localizeSyncTarget(target: string, locale: Locale): string {
  if (locale !== "en-US") return target;
  const map: Record<string, string> = {
    来源: "Source",
    文献评分: "Paper scoring",
    巡检: "Patrol",
    每日破茧: "Daily pick",
    "截稿/放榜": "Deadlines/Releases",
    日历: "Calendar",
    放榜: "Releases",
    待推送论文: "Deferred papers",
    备份目录: "Backup folder",
    下载目录: "Downloads folder",
  };
  return map[target] ?? target;
}

function localizeSyncIssueMsg(msg: string, locale: Locale): string {
  if (locale !== "en-US") return msg;
  const exact: Record<string, string> = {
    来源采集未完成: "Source fetch incomplete",
    巡检未能启动: "Patrol failed to start",
    "因休眠或断网暂缓，联网后将自动补跑": "Deferred offline; will auto-resume when online",
    "因休眠或断网中断，稍后将自动补跑": "Interrupted offline; will auto-resume shortly",
    "大面积来源失败，自动补跑次数已用尽": "Widespread failures; auto-retry limit reached",
    巡检失败: "Patrol failed",
    新闻源请求失败: "News source request failed",
    未解析到有效文章: "No valid articles parsed",
    来源返回空列表: "Source returned empty list",
    任务租约已过期: "Job lease expired",
    本次同步未完成: "Sync did not complete",
    公开论文检查失败: "Public paper check failed",
    手动同步未完成: "Manual sync incomplete",
    "备份目录不可用，请检查挂载": "Backup folder unavailable; check mount",
    请检查备份设置与磁盘状态: "Check backup settings and disk status",
    监听未启动: "Watcher not started",
  };
  if (exact[msg]) return exact[msg];
  let m = /^(\d+)\s+篇待补评分$/.exec(msg);
  if (m) return `${m[1]} papers pending scoring`;
  m = /^(\d+)\s+个批次使用备用评分$/.exec(msg);
  if (m) return `${m[1]} batches used fallback scoring`;
  m = /^(\d+)\s+篇等待后续推送$/.exec(msg);
  if (m) return `${m[1]} papers waiting for next batch`;
  return msg;
}

export function SyncHealthCard() {
  const t = useT("settings");
  const { locale } = useLocale();
  const { data, error, mutate, isValidating } = useResource(
    "/api/sync/health",
    SyncHealthSchema,
  );
  const [rechecking, setRechecking] = useState(false);
  const busyRef = useRef(false);

  useEffect(() => {
    function handleSyncCompleted() {
      void mutate();
    }
    window.addEventListener("folio:sync-completed", handleSyncCompleted);
    return () => {
      window.removeEventListener("folio:sync-completed", handleSyncCompleted);
    };
  }, [mutate]);

  async function handleRecheck() {
    if (busyRef.current || rechecking) return;
    busyRef.current = true;
    setRechecking(true);
    try {
      await mutate();
    } finally {
      busyRef.current = false;
      setRechecking(false);
    }
  }

  const nowMs = data ? Date.parse(data.checkedAt) : 0;
  const isBusy = rechecking || isValidating;

  return (
    <section
      id="sync-health"
      className={styles.section}
      aria-labelledby="sync-health-title"
      data-sync-health-card="true"
    >
      <div className={styles.headerRow}>
        <div className={styles.titleGroup}>
          <h2 id="sync-health-title" className={styles.title}>
            <Activity aria-hidden="true" />
            {t("syncHealthTitle")}
          </h2>
          {data && (
            <span
              className={styles.overallBadge}
              data-overall={data.overall}
              data-sync-health-overall="true"
            >
              <span
                className={styles.dot}
                data-status={data.overall}
                aria-hidden="true"
              />
              <span>{formatOverallStatus(data.overall, locale)}</span>
            </span>
          )}
        </div>

        <div className={styles.headerActions}>
          {data && (
            <span
              className={styles.checkedMeta}
              data-sync-health-checked-at="true"
            >
              {t("syncCheckedAt", {
                time: formatSyncTimestamp(data.checkedAt, nowMs, { locale }),
              })}
              {locale === "en-US" ? " · UTC+8" : ""}
            </span>
          )}
          <button
            type="button"
            className={styles.recheckBtn}
            disabled={isBusy}
            aria-busy={isBusy}
            data-sync-health-recheck="true"
            onClick={() => void handleRecheck()}
          >
            <RefreshCw
              className={isBusy ? "animate-spin" : undefined}
              aria-hidden="true"
            />
            <span>{isBusy ? t("syncChecking") : t("syncRecheck")}</span>
          </button>
        </div>
      </div>

      <div className={styles.card}>
        {error && !data ? (
          <div className={styles.errorBox} role="status">
            <span>{t("syncLoadError")}</span>
            <button
              type="button"
              className={styles.recheckBtn}
              disabled={isBusy}
              onClick={() => void handleRecheck()}
            >
              {t("retry")}
            </button>
          </div>
        ) : !data ? (
          <div className={styles.loadingBox}>{t("syncLoading")}</div>
        ) : (
          <ul
            className={styles.list}
            aria-label={t("syncListAria")}
            data-sync-health-list="true"
          >
            {data.modules.map((mod) => {
              const triggerLabel = formatTriggerLabel(mod.lastTrigger, locale);
              const triggerSuffix = triggerLabel ? ` · ${triggerLabel}` : "";
              const primaryTimeText = mod.lastSuccessAt
                ? t("syncLastSuccess", {
                    time: formatSyncTimestamp(mod.lastSuccessAt, nowMs, {
                      locale,
                    }),
                  })
                : mod.lastAttemptAt
                  ? t("syncLastAttempt", {
                      time: formatSyncTimestamp(mod.lastAttemptAt, nowMs, {
                        locale,
                      }),
                    })
                  : t("syncNoRuns");
              const secondaryTimeText = mod.nextScheduledAt
                ? t("syncNextRun", {
                    time: formatSyncTimestamp(mod.nextScheduledAt, nowMs, {
                      includeTodayPrefix: true,
                      locale,
                    }),
                  })
                : !mod.enabled
                  ? t("syncPaused")
                  : !mod.autoScheduled
                    ? t("syncManualOnly")
                    : t("syncEventDriven");
              const modStatusLabel = formatModuleStatus(mod.status, locale);
              const displayName =
                locale === "en-US" ? MODULE_NAMES_EN[mod.id] : mod.name;
              const displaySchedule = localizeSyncSchedule(
                mod.scheduleLabel,
                locale,
              );
              const displaySummary = localizeSyncSummary(mod.summary, locale);

              return (
                <li
                  key={mod.id}
                  className={styles.row}
                  data-sync-module={mod.id}
                  data-sync-status={mod.status}
                >
                  <div className={styles.rowMain}>
                    <div className={styles.identityCol}>
                      <div className={styles.nameLine}>
                        <span
                          className={styles.dot}
                          data-status={mod.status}
                          title={t("syncStatusTitle", {
                            status: modStatusLabel,
                          })}
                          aria-label={t("syncStatusTitle", {
                            status: modStatusLabel,
                          })}
                        />
                        <span className={styles.moduleName}>{displayName}</span>
                        {!mod.enabled ? (
                          <span className={styles.modeHint}>
                            {t("syncDisabledHint")}
                          </span>
                        ) : !mod.autoScheduled ? (
                          <span className={styles.modeHint}>
                            {t("syncManualHint")}
                          </span>
                        ) : null}
                      </div>
                      <span
                        className={styles.scheduleText}
                        title={displaySchedule}
                      >
                        {displaySchedule}
                      </span>
                    </div>

                    <div
                      className={styles.summaryCol}
                      data-status={mod.status}
                      data-sync-summary={mod.id}
                    >
                      {displaySummary}
                    </div>

                    <div className={styles.timesCol} data-sync-times={mod.id}>
                      <span className={styles.timePrimary}>
                        {primaryTimeText}
                        {triggerSuffix && (
                          <span className={styles.triggerTag}>
                            {triggerSuffix}
                          </span>
                        )}
                      </span>
                      <span className={styles.timeSecondary}>
                        {secondaryTimeText}
                      </span>
                    </div>
                  </div>

                  {mod.issues.length === 1 && (
                    <div
                      className={styles.issueLine}
                      data-status={mod.status}
                      data-sync-issues={mod.id}
                    >
                      <span className={styles.issueTarget}>
                        {localizeSyncTarget(mod.issues[0]!.target, locale)}
                      </span>
                      <span className={styles.issueStage}>
                        {" · "}
                        {formatIssueStage(mod.issues[0]!.stage, locale)}
                        {" · "}
                      </span>
                      <span>
                        {localizeSyncIssueMsg(mod.issues[0]!.message, locale)}
                      </span>
                    </div>
                  )}

                  {mod.issues.length > 1 && (
                    <details
                      className={styles.issueDetails}
                      data-status={mod.status}
                      data-sync-issues={mod.id}
                    >
                      <summary className={styles.issueSummary}>
                        <span className={styles.issueTarget}>
                          {localizeSyncTarget(mod.issues[0]!.target, locale)}
                        </span>
                        <span className={styles.issueStage}>
                          {" · "}
                          {formatIssueStage(mod.issues[0]!.stage, locale)}
                          {" · "}
                        </span>
                        <span>
                          {localizeSyncIssueMsg(mod.issues[0]!.message, locale)}
                        </span>
                        <span className={styles.issueStage}>
                          {t("syncIssuesTotal", { count: mod.issues.length })}
                        </span>
                      </summary>
                      <ul className={styles.issueList}>
                        {mod.issues.map((item, idx) => (
                          <li
                            key={`${item.target}-${item.stage}-${idx}`}
                            className={styles.issueItem}
                            data-issue-stage={item.stage}
                          >
                            <span className={styles.issueTarget}>
                              {localizeSyncTarget(item.target, locale)}
                            </span>
                            {" · "}
                            {formatIssueStage(item.stage, locale)}
                            {" · "}
                            {localizeSyncIssueMsg(item.message, locale)}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
