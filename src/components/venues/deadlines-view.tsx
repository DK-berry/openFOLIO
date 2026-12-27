"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useSWRConfig } from "swr";
import {
  ArrowUpRight,
  Calendar,
  CalendarDays,
  Download,
  LoaderCircle,
  Radar,
  RefreshCw,
  Search,
} from "lucide-react";
import {
  CategorySchema,
  DeadlineListSchema,
  ReleaseListSchema,
  SyncResultSchema,
} from "@/server/deadlines/schemas";
import { RADAR_LATEST_COUNT } from "@/shared/radar-feed-contract";
import { request, useResource } from "../api";
import { ToolbarPortal } from "../layout/toolbar-portal";
import { Empty, Loading, LoadError, useToast } from "../ui/feedback";
import { Select } from "../ui/select";
import {
  buildTimelineNodes,
  CATEGORY_LABELS,
  filterDeadlines,
  formatCountdownBadge,
  formatRankBadge,
  formatReleaseWatchStatus,
  sortDeadlines,
  summarizeDeadlines,
  type ConferenceDeadlineItem,
  type DeadlineCategoryFilter,
  type DeadlineRankFilter,
  type DeadlineScope,
  type DeadlineStageFilter,
} from "./deadlines-format";
import styles from "./deadlines.module.css";

const STAGE_OPTIONS: ReadonlyArray<[DeadlineStageFilter, string]> = [
  ["all", "全部"],
  ["upcoming", "即将截稿"],
  ["awaiting_public_list", "等待放榜"],
  ["synced", "已同步"],
];

const RANK_OPTIONS: ReadonlyArray<[DeadlineRankFilter, string]> = [
  ["all", "全部等级"],
  ["A", "CCF A"],
  ["B", "CCF B"],
  ["priority", "优先来源"],
];

export function DeadlinesView({
  onSwitchToCoverage,
}: {
  onSwitchToCoverage?: () => void;
}) {
  const toast = useToast();
  const { mutate: mutateGlobal } = useSWRConfig();

  const { data, error, mutate } = useResource(
    "/api/deadlines?scope=all",
    DeadlineListSchema,
  );

  const [scopeOverride, setScopeOverride] = useState<DeadlineScope | null>(null);
  const [stage, setStage] = useState<DeadlineStageFilter>("all");
  const [rank, setRank] = useState<DeadlineRankFilter>("all");
  const [category, setCategory] = useState<DeadlineCategoryFilter>("all");
  const [query, setQuery] = useState("");
  const [syncingCalendar, setSyncingCalendar] = useState(false);
  const [checkingAll, setCheckingAll] = useState(false);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const allItems = useMemo(() => data?.items ?? [], [data?.items]);
  const hasTrackedVenues = (data?.stats.tracked ?? 0) > 0;
  const scope: DeadlineScope =
    scopeOverride ?? (hasTrackedVenues ? "tracked" : "all");

  const summary = useMemo(
    () => summarizeDeadlines(allItems, scope),
    [allItems, scope],
  );

  const visibleItems = useMemo(() => {
    const filtered = filterDeadlines(allItems, {
      scope,
      stage,
      rank,
      category,
      query,
    });
    return sortDeadlines(filtered);
  }, [allItems, scope, stage, rank, category, query]);

  const hasActiveFilter =
    stage !== "all" ||
    rank !== "all" ||
    category !== "all" ||
    query.trim().length > 0;

  function resetFilters() {
    setStage("all");
    setRank("all");
    setCategory("all");
    setQuery("");
  }

  async function handleSyncCalendar() {
    if (syncingCalendar) return;
    setSyncingCalendar(true);
    try {
      const result = await request(
        "/api/deadlines/sync",
        SyncResultSchema,
        "POST",
      );
      await mutate();
      if (result.updated > 0) {
        toast(
          result.failed.length > 0
            ? `截稿日历已更新 ${result.updated} 届（${result.failed.length} 项上游源暂不可达）`
            : `截稿日历已同步：更新 ${result.updated} 届会议`,
        );
      } else if (result.failed.length > 0) {
        toast(`同步完成：暂无变更（${result.failed.length} 项上游源暂不可达）`);
      } else {
        toast("截稿日历已是最新");
      }
    } catch (err) {
      toast(
        err instanceof Error ? err.message : "同步截稿日历失败，请稍后重试",
        true,
      );
    } finally {
      setSyncingCalendar(false);
    }
  }

  async function notifyIfImported(importedTotal: number) {
    if (importedTotal > 0) {
      await mutateGlobal(RADAR_LATEST_COUNT);
      window.dispatchEvent(new Event("folio:sync-completed"));
    }
  }

  async function handleCheckAllReleases() {
    if (checkingAll) return;
    setCheckingAll(true);
    try {
      const result = await request(
        "/api/releases/check",
        ReleaseListSchema,
        "POST",
      );
      await mutate();
      const importedTotal = result.items.reduce(
        (sum, item) => sum + item.importedCount,
        0,
      );
      const awaitingCount = result.items.filter(
        (item) => item.status === "awaiting_public_list",
      ).length;
      const errorCount = result.items.filter(
        (item) => item.status === "error",
      ).length;
      await notifyIfImported(importedTotal);

      if (result.items.length === 0) {
        toast("当前窗口内暂无需要复核的放榜会议");
      } else if (importedTotal > 0) {
        toast(
          `放榜复核完成：已严筛同步 ${importedTotal} 篇新放榜论文进待审阅`,
        );
      } else if (awaitingCount > 0) {
        toast(
          `已复核 ${result.items.length} 项：${awaitingCount} 届仍在等待公开录用名单`,
        );
      } else if (errorCount > 0) {
        toast(
          `已复核 ${result.items.length} 项，其中 ${errorCount} 项探测异常可重试`,
          true,
        );
      } else {
        toast(`已复核 ${result.items.length} 项放榜监控，暂无新增录用论文`);
      }
    } catch (err) {
      toast(
        err instanceof Error ? err.message : "检查放榜状态失败，请稍后重试",
        true,
      );
    } finally {
      setCheckingAll(false);
    }
  }

  async function handleCheckSingleRelease(item: ConferenceDeadlineItem) {
    if (checkingId || checkingAll) return;
    setCheckingId(item.id);
    try {
      const result = await request(
        "/api/releases/check",
        ReleaseListSchema,
        "POST",
        { id: item.id },
      );
      await mutate();
      const updated = result.items[0];
      if (!updated) {
        toast(`未找到 ${item.title} ${item.year} 的放榜记录`, true);
        return;
      }
      await notifyIfImported(updated.importedCount);
      if (updated.importedCount > 0) {
        toast(
          `${item.title} ${item.year} 已严筛同步 ${updated.importedCount} 篇论文进待审阅`,
        );
      } else if (updated.status === "awaiting_public_list") {
        toast(
          `${item.title} ${item.year} 公开录用名单尚未更新，系统将每日自动复查`,
        );
      } else if (updated.status === "error") {
        toast(`${item.title} ${item.year} 探测异常，请稍后重试`, true);
      } else {
        toast(`${item.title} ${item.year} 放榜状态已刷新`);
      }
    } catch (err) {
      toast(
        err instanceof Error ? err.message : "检查该会议放榜失败，请重试",
        true,
      );
    } finally {
      setCheckingId(null);
    }
  }

  async function handleToggleWatch(item: ConferenceDeadlineItem) {
    if (togglingId) return;
    const nextEnabled = !item.releaseWatch.enabled;
    setTogglingId(item.id);
    try {
      const result = await request(
        "/api/releases/check",
        ReleaseListSchema,
        "POST",
        { id: item.id, enabled: nextEnabled },
      );
      await mutate();
      const imported = result.items.reduce(
        (sum, entry) => sum + entry.importedCount,
        0,
      );
      await notifyIfImported(imported);
      toast(
        nextEnabled
          ? `已开启 ${item.title} ${item.year} 放榜自动监控`
          : `已暂停 ${item.title} ${item.year} 放榜自动监控`,
      );
    } catch (err) {
      toast(
        err instanceof Error ? err.message : "更新放榜监控开关失败，请重试",
        true,
      );
    } finally {
      setTogglingId(null);
    }
  }

  const icsHref = `/api/deadlines/ics?scope=${scope}`;

  const toolbarActions = (
    <div className={styles.toolbarActions} data-deadlines-actions="true">
      <button
        type="button"
        className={styles.toolbarBtn}
        disabled={syncingCalendar}
        data-deadlines-sync-btn="true"
        onClick={() => void handleSyncCalendar()}
      >
        {syncingCalendar ? (
          <LoaderCircle className="animate-spin" aria-hidden="true" />
        ) : (
          <RefreshCw aria-hidden="true" />
        )}
        <span>{syncingCalendar ? "同步中…" : "同步日历"}</span>
      </button>

      <button
        type="button"
        className={styles.toolbarBtn}
        disabled={checkingAll}
        data-deadlines-check-btn="true"
        onClick={() => void handleCheckAllReleases()}
      >
        {checkingAll ? (
          <LoaderCircle className="animate-spin" aria-hidden="true" />
        ) : (
          <Radar aria-hidden="true" />
        )}
        <span>{checkingAll ? "检查中…" : "检查放榜"}</span>
      </button>

      <a
        href={icsHref}
        download="folio-deadlines.ics"
        className={styles.toolbarBtn}
        data-deadlines-ics-link="true"
      >
        <Download aria-hidden="true" />
        <span>导出 .ics</span>
      </a>
    </div>
  );

  if (error) {
    return (
      <>
        <ToolbarPortal>{toolbarActions}</ToolbarPortal>
        <LoadError retry={() => void mutate()} />
      </>
    );
  }

  if (!data) {
    return (
      <>
        <ToolbarPortal>{toolbarActions}</ToolbarPortal>
        <Loading />
      </>
    );
  }

  return (
    <>
      <ToolbarPortal>{toolbarActions}</ToolbarPortal>

      <div className={styles.scrollArea} data-deadlines-view="true">
        <div className={styles.container}>
          <section
            className={styles.controlCard}
            aria-label="截稿与放榜筛选控制"
            data-deadlines-controls="true"
          >
            <div className={styles.summaryRow}>
              <div className={styles.summaryLeft}>
                <div
                  className="tabs"
                  role="group"
                  aria-label="会议范围切换"
                  data-deadlines-scope-tabs="true"
                >
                  <button
                    type="button"
                    aria-pressed={scope === "tracked"}
                    data-scope="tracked"
                    onClick={() => setScopeOverride("tracked")}
                  >
                    我追踪的会议
                    <span className={styles.scopeCount}>{summary.tracked}</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={scope === "all"}
                    data-scope="all"
                    onClick={() => setScopeOverride("all")}
                  >
                    全部顶会
                    <span className={styles.scopeCount}>{summary.total}</span>
                  </button>
                </div>

                <div
                  className={styles.metricsStrip}
                  data-deadlines-summary="true"
                >
                  <span>共 {summary.scopedTotal} 届</span>
                  <span className={styles.metricSep} aria-hidden="true">
                    ·
                  </span>
                  <span>已追踪会议 {summary.tracked}</span>
                  <span className={styles.metricSep} aria-hidden="true">
                    ·
                  </span>
                  <button
                    type="button"
                    className={styles.metricPill}
                    data-active={stage === "upcoming"}
                    onClick={() =>
                      setStage((cur) =>
                        cur === "upcoming" ? "all" : "upcoming",
                      )
                    }
                  >
                    即将截稿 {summary.upcomingSubmissions}
                  </button>
                  <button
                    type="button"
                    className={
                      summary.awaitingPublicList > 0
                        ? `${styles.metricPill} ${styles.metricPillAwaiting}`
                        : styles.metricPill
                    }
                    data-active={stage === "awaiting_public_list"}
                    data-summary-awaiting="true"
                    onClick={() =>
                      setStage((cur) =>
                        cur === "awaiting_public_list"
                          ? "all"
                          : "awaiting_public_list",
                      )
                    }
                  >
                    等待公开录用名单 {summary.awaitingPublicList}
                  </button>
                </div>
              </div>

              <span
                className={styles.tzNote}
                title="当前内置 CCF 计算机领域顶会截稿日历；其他学科期刊与会议请在「刊会覆盖」中自由追踪。"
              >
                CCF 截稿 · 北京时间 (UTC+8)
              </span>
            </div>

            <div className={styles.filterRow}>
              <div
                className="tabs"
                role="group"
                aria-label="按截稿与放榜阶段筛选"
                data-deadlines-stage-tabs="true"
              >
                {STAGE_OPTIONS.map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={stage === key}
                    data-stage-filter={key}
                    onClick={() => setStage(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <Select
                size="md"
                active={rank !== "all"}
                aria-label="按会议等级筛选"
                value={rank}
                data-deadlines-rank-select="true"
                onChange={(e) => setRank(e.target.value as DeadlineRankFilter)}
              >
                {RANK_OPTIONS.map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </Select>

              <Select
                size="md"
                active={category !== "all"}
                aria-label="按学科分类筛选"
                value={category}
                data-deadlines-category-select="true"
                onChange={(e) =>
                  setCategory(e.target.value as DeadlineCategoryFilter)
                }
              >
                <option value="all">全部学科</option>
                {CategorySchema.options.map((cat) => (
                  <option key={cat} value={cat}>
                    {CATEGORY_LABELS[cat]}
                  </option>
                ))}
              </Select>

              <label className={`search ${styles.searchInput}`}>
                <Search aria-hidden="true" />
                <input
                  type="search"
                  aria-label="搜索会议名称或地点"
                  placeholder="搜索会议…"
                  value={query}
                  data-deadlines-search="true"
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>

              {hasActiveFilter && (
                <button
                  type="button"
                  className={styles.resetBtn}
                  onClick={resetFilters}
                >
                  重置
                </button>
              )}
            </div>
          </section>

          {visibleItems.length === 0 ? (
            scope === "tracked" && summary.tracked === 0 && !hasActiveFilter ? (
              <Empty
                icon={<CalendarDays size={36} className="accent" />}
                title="已追踪刊会中还没有启用的会议"
                description="可先查看全部顶会截稿日历，或前往刊会覆盖启用你关注的会议。"
              >
                <div className="flex flex-wrap justify-center gap-2">
                  <button
                    type="button"
                    className="primary"
                    onClick={() => setScopeOverride("all")}
                  >
                    查看全部顶会
                  </button>
                  {onSwitchToCoverage && (
                    <button
                      type="button"
                      className="secondary"
                      onClick={onSwitchToCoverage}
                    >
                      前往刊会覆盖
                    </button>
                  )}
                </div>
              </Empty>
            ) : (
              <Empty
                icon={<Calendar size={34} className="accent" />}
                title="没有匹配的会议截稿"
                description="试试调整阶段、等级、学科筛选或清空搜索关键词。"
              >
                <button
                  type="button"
                  className="secondary"
                  onClick={resetFilters}
                >
                  重置筛选
                </button>
              </Empty>
            )
          ) : (
            <div className={styles.list} data-deadlines-list="true">
              {visibleItems.map((item) => {
                const rankBadge = formatRankBadge(item);
                const countdown = formatCountdownBadge(item);
                const releaseStatus = formatReleaseWatchStatus(item);
                const nodes = buildTimelineNodes(item.milestones);
                const isCheckingThis = checkingId === item.id;
                const isTogglingThis = togglingId === item.id;

                return (
                  <article
                    key={item.id}
                    className={styles.card}
                    data-deadline-card={item.id}
                    data-priority={
                      item.releaseWatch.status === "awaiting_public_list"
                        ? "awaiting"
                        : undefined
                    }
                  >
                    <div className={styles.cardHeader}>
                      <div className={styles.cardTitleGroup}>
                        <strong className={styles.confTitle}>
                          {item.title} {item.year}
                        </strong>

                        {rankBadge && (
                          <span
                            className={styles.rankBadge}
                            data-tone={rankBadge.tone}
                            title={rankBadge.title ?? undefined}
                            data-rank-badge={item.id}
                          >
                            {rankBadge.label}
                          </span>
                        )}

                        {scope === "all" && item.isTracked && (
                          <span className={styles.trackedTag}>
                            <span
                              className={styles.trackedDot}
                              aria-hidden="true"
                            />
                            已追踪
                          </span>
                        )}

                        <span
                          className={styles.countdownPill}
                          data-tone={countdown.tone}
                          data-countdown={item.id}
                        >
                          {countdown.text}
                        </span>
                      </div>

                      <div className={styles.watchHeaderRight}>
                        <div className={styles.watchStatusGroup}>
                          {releaseStatus.linkToTriage ? (
                            <Link
                              href="/triage"
                              className={`${styles.statusBadge} ${styles.statusLink}`}
                              data-tone={releaseStatus.tone}
                              data-release-status={item.releaseWatch.status}
                              title={releaseStatus.rawNote ?? undefined}
                            >
                              <span>{releaseStatus.label}</span>
                              <ArrowUpRight size={12} aria-hidden="true" />
                            </Link>
                          ) : (
                            <span
                              className={styles.statusBadge}
                              data-tone={releaseStatus.tone}
                              data-release-status={item.releaseWatch.status}
                              title={releaseStatus.rawNote ?? undefined}
                            >
                              {releaseStatus.label}
                            </span>
                          )}

                          {releaseStatus.errorStageLabel && (
                            <span
                              className={styles.stageBadge}
                              data-release-error-stage={
                                item.releaseWatch.errorStage
                              }
                            >
                              {releaseStatus.errorStageLabel}
                            </span>
                          )}

                          {releaseStatus.deferredHint && (
                            <span
                              className={styles.deferredHint}
                              data-release-deferred={item.id}
                              title="受每日控量保护，剩余高相关论文将在下一轮自动送入待审阅"
                            >
                              {releaseStatus.deferredHint}
                            </span>
                          )}
                        </div>

                        <span className={styles.switchLabel}>
                          <span>放榜监控</span>
                          <button
                            type="button"
                            role="switch"
                            aria-label={`放榜监控 ${item.title} ${item.year}`}
                            aria-checked={item.releaseWatch.enabled}
                            disabled={isTogglingThis || checkingAll}
                            className="switch"
                            data-watch-switch={item.id}
                            onClick={() => void handleToggleWatch(item)}
                          />
                        </span>
                      </div>
                    </div>

                    <div className={styles.metaLine}>
                      <span className={styles.fullName}>{item.fullName}</span>
                      {item.dateText && (
                        <>
                          <span className={styles.metaDot} aria-hidden="true">
                            ·
                          </span>
                          <span>{item.dateText}</span>
                        </>
                      )}
                      {item.place && (
                        <>
                          <span className={styles.metaDot} aria-hidden="true">
                            ·
                          </span>
                          <span>{item.place}</span>
                        </>
                      )}
                      {item.acceptRateSummary && (
                        <>
                          <span className={styles.metaDot} aria-hidden="true">
                            ·
                          </span>
                          <span className={styles.acceptRate}>
                            录用率 {item.acceptRateSummary}
                          </span>
                        </>
                      )}
                    </div>

                    <div
                      className={styles.timelineWrap}
                      data-deadline-timeline={item.id}
                    >
                      {nodes.length > 0 ? (
                        <div className={styles.timelineTrack}>
                          {nodes.map((node) => (
                            <div
                              key={node.key}
                              className={styles.timelineNode}
                              data-state={node.state}
                              title={node.tooltip}
                            >
                              <div className={styles.nodeRailRow}>
                                <span
                                  className={styles.nodeDot}
                                  data-state={node.state}
                                  aria-hidden="true"
                                />
                                <span
                                  className={styles.nodeConnector}
                                  aria-hidden="true"
                                />
                              </div>
                              <span className={styles.nodeLabel}>
                                {node.label}
                              </span>
                              <span className={styles.nodeDate}>
                                {node.beijingDate}
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <span className={styles.timelineEmpty}>
                          官方关键截稿时间待公布 · 可点击右上角「同步日历」刷新
                        </span>
                      )}
                    </div>

                    <div className={styles.cardFooter}>
                      {releaseStatus.note && (
                        <p
                          className={styles.releaseNote}
                          data-tone={releaseStatus.tone}
                          data-release-note={item.id}
                          title={releaseStatus.rawNote ?? releaseStatus.note}
                        >
                          {releaseStatus.note}
                        </p>
                      )}

                      <div className={styles.cardActions}>
                        <button
                          type="button"
                          className={styles.checkBtn}
                          disabled={isCheckingThis || checkingAll}
                          data-check-release={item.id}
                          onClick={() => void handleCheckSingleRelease(item)}
                        >
                          {isCheckingThis ? (
                            <LoaderCircle
                              className="animate-spin"
                              aria-hidden="true"
                            />
                          ) : (
                            <Radar aria-hidden="true" />
                          )}
                          <span>{isCheckingThis ? "检查中…" : "检查放榜"}</span>
                        </button>

                        {item.websiteUrl && (
                          <a
                            href={item.websiteUrl}
                            target="_blank"
                            rel="noreferrer"
                            className={styles.extLink}
                          >
                            <span>官网</span>
                            <ArrowUpRight aria-hidden="true" />
                          </a>
                        )}

                        {item.openreviewUrl && (
                          <a
                            href={item.openreviewUrl}
                            target="_blank"
                            rel="noreferrer"
                            className={styles.extLink}
                          >
                            <span>OpenReview</span>
                            <ArrowUpRight aria-hidden="true" />
                          </a>
                        )}

                        {item.papercopilotUrl && (
                          <a
                            href={item.papercopilotUrl}
                            target="_blank"
                            rel="noreferrer"
                            className={styles.extLink}
                          >
                            <span>PaperCopilot</span>
                            <ArrowUpRight aria-hidden="true" />
                          </a>
                        )}

                        <a
                          href={`/api/deadlines/ics?id=${encodeURIComponent(item.id)}`}
                          download={`${item.id}.ics`}
                          className={styles.extLink}
                          data-single-ics={item.id}
                        >
                          <Download aria-hidden="true" />
                          <span>.ics</span>
                        </a>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
