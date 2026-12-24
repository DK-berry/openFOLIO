"use client";

import { useEffect, useRef, useState } from "react";
import { Activity, RefreshCw } from "lucide-react";
import { SyncHealthSchema, type SyncHealth } from "@/server/sync-health";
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

export const MODULE_STATUS_LABELS: Record<
  SyncHealth["modules"][number]["status"],
  string
> = {
  healthy: "正常",
  degraded: "降级",
  error: "异常",
  idle: "空闲",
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

export function formatOverallStatus(overall: SyncHealth["overall"]): string {
  return OVERALL_STATUS_LABELS[overall];
}

export function formatIssueStage(stage: string): string {
  return ISSUE_STAGE_LABELS[stage] ?? stage;
}

export function formatTriggerLabel(
  trigger: SyncHealth["modules"][number]["lastTrigger"],
): string | null {
  if (trigger === "auto") return "自动";
  if (trigger === "manual") return "手动";
  return null;
}

function shanghaiDayKey(ts: number): string {
  return new Date(ts + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10);
}

export function formatSyncTimestamp(
  iso: string | null,
  now = Date.now(),
  options?: { includeTodayPrefix?: boolean },
): string {
  if (!iso) return "—";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "—";

  const time = SHANGHAI_TIME_FMT.format(new Date(ts));
  const targetDay = shanghaiDayKey(ts);
  const today = shanghaiDayKey(now);
  const yesterday = shanghaiDayKey(now - DAY_MS);
  const tomorrow = shanghaiDayKey(now + DAY_MS);

  if (targetDay === today) {
    return options?.includeTodayPrefix ? `今日 ${time}` : time;
  }
  if (targetDay === yesterday) {
    return `昨日 ${time}`;
  }
  if (targetDay === tomorrow) {
    return `明日 ${time}`;
  }
  return `${SHANGHAI_MONTH_DAY_FMT.format(new Date(ts))} ${time}`;
}

export function formatSyncIssueLine(
  issue: SyncHealth["modules"][number]["issues"][number],
): string {
  return `${issue.target} · ${formatIssueStage(issue.stage)} · ${issue.message}`;
}

export function SyncHealthCard() {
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
            后台同步健康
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
              <span>{formatOverallStatus(data.overall)}</span>
            </span>
          )}
        </div>

        <div className={styles.headerActions}>
          {data && (
            <span
              className={styles.checkedMeta}
              data-sync-health-checked-at="true"
            >
              检查于 {formatSyncTimestamp(data.checkedAt, nowMs)}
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
            <span>{isBusy ? "检查中…" : "重新检查"}</span>
          </button>
        </div>
      </div>

      <div className={styles.card}>
        {error && !data ? (
          <div className={styles.errorBox} role="status">
            <span>暂时无法获取后台同步健康状态。</span>
            <button
              type="button"
              className={styles.recheckBtn}
              disabled={isBusy}
              onClick={() => void handleRecheck()}
            >
              重试
            </button>
          </div>
        ) : !data ? (
          <div className={styles.loadingBox}>正在检查后台同步状态…</div>
        ) : (
          <ul
            className={styles.list}
            aria-label="后台同步模块运行状态"
            data-sync-health-list="true"
          >
            {data.modules.map((mod) => {
              const triggerLabel = formatTriggerLabel(mod.lastTrigger);
              const triggerSuffix = triggerLabel ? ` · ${triggerLabel}` : "";
              const primaryTimeText = mod.lastSuccessAt
                ? `上次成功 ${formatSyncTimestamp(mod.lastSuccessAt, nowMs)}`
                : mod.lastAttemptAt
                  ? `上次尝试 ${formatSyncTimestamp(mod.lastAttemptAt, nowMs)}`
                  : "尚无运行记录";
              const secondaryTimeText = mod.nextScheduledAt
                ? `下次 ${formatSyncTimestamp(mod.nextScheduledAt, nowMs, {
                    includeTodayPrefix: true,
                  })}`
                : !mod.enabled
                  ? "已暂停"
                  : !mod.autoScheduled
                    ? "仅手动触发"
                    : "按事件触发";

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
                          title={`状态：${MODULE_STATUS_LABELS[mod.status]}`}
                          aria-label={`状态：${MODULE_STATUS_LABELS[mod.status]}`}
                        />
                        <span className={styles.moduleName}>{mod.name}</span>
                        {!mod.enabled ? (
                          <span className={styles.modeHint}>未启用</span>
                        ) : !mod.autoScheduled ? (
                          <span className={styles.modeHint}>仅手动</span>
                        ) : null}
                      </div>
                      <span
                        className={styles.scheduleText}
                        title={mod.scheduleLabel}
                      >
                        {mod.scheduleLabel}
                      </span>
                    </div>

                    <div
                      className={styles.summaryCol}
                      data-status={mod.status}
                      data-sync-summary={mod.id}
                    >
                      {mod.summary}
                    </div>

                    <div
                      className={styles.timesCol}
                      data-sync-times={mod.id}
                    >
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
                        {mod.issues[0]!.target}
                      </span>
                      <span className={styles.issueStage}>
                        {" · "}
                        {formatIssueStage(mod.issues[0]!.stage)}
                        {" · "}
                      </span>
                      <span>{mod.issues[0]!.message}</span>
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
                          {mod.issues[0]!.target}
                        </span>
                        <span className={styles.issueStage}>
                          {" · "}
                          {formatIssueStage(mod.issues[0]!.stage)}
                          {" · "}
                        </span>
                        <span>{mod.issues[0]!.message}</span>
                        <span className={styles.issueStage}>
                          {" "}
                          （共 {mod.issues.length} 项）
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
                              {item.target}
                            </span>
                            {" · "}
                            {formatIssueStage(item.stage)}
                            {" · "}
                            {item.message}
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
