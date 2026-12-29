"use client";
import { BusyIcon, BusyLabel, RefreshIcon, StableLabel, useDelayedLoading } from "../ui/timing";
import { Tooltip } from "../ui/tooltip";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useSWRConfig } from "swr";
import {
  ArrowUpRight,
  Calendar,
  CalendarDays,
  Download,
  Radar,
  Search,
} from "lucide-react";
import {
  CategorySchema,
  DeadlineListSchema,
  ReleaseListSchema,
  SyncResultSchema,
} from "@/server/deadlines/schemas";
import { RADAR_LATEST_COUNT } from "@/shared/radar-feed-contract";
import { useLocale } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
import { request, useResource } from "../api";
import { ToolbarPortal } from "../layout/toolbar-portal";
import { Empty, InlineError, ListSkeleton, LoadError, useToast } from "../ui/feedback";
import { Select } from "../ui/select";
import {
  buildTimelineNodes,
  filterDeadlines,
  formatCategoryLabel,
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

export function DeadlinesView({
  onSwitchToCoverage,
}: {
  onSwitchToCoverage?: () => void;
}) {
  const t = useT("venues");
  const { locale } = useLocale();
  const toast = useToast();
  const { mutate: mutateGlobal } = useSWRConfig();

  const stageOptions: ReadonlyArray<[DeadlineStageFilter, string]> = [
    ["all", t("stageAll")],
    ["upcoming", t("stageUpcoming")],
    ["awaiting_public_list", t("stageAwaiting")],
    ["synced", t("stageSynced")],
  ];

  const rankOptions: ReadonlyArray<[DeadlineRankFilter, string]> = [
    ["all", t("rankAll")],
    ["A", "CCF A"],
    ["B", "CCF B"],
    ["priority", t("rankPriority")],
  ];

  const { data, error, mutate } = useResource(
    "/api/deadlines?scope=all",
    DeadlineListSchema,
  );

  const [scopeOverride, setScopeOverride] = useState<DeadlineScope | null>(null);
  const [stage, setStage] = useState<DeadlineStageFilter>("all");
  const [rank, setRank] = useState<DeadlineRankFilter>("all");
  const [category, setCategory] = useState<DeadlineCategoryFilter>("all");
  const [query, setQuery] = useState("");
  const showSkeleton = useDelayedLoading(!data);
  const [failure, setFailure] = useState<{ message: string; retry: () => void }>();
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
    setFailure(undefined);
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
            ? t("syncUpdatedPartialToast", {
                updated: result.updated,
                failed: result.failed.length,
              })
            : t("syncUpdatedToast", { count: result.updated }),
        );
      } else if (result.failed.length > 0) {
        toast(t("syncNoChangePartialToast", { failed: result.failed.length }));
      } else {
        toast(t("syncUpToDateToast"));
      }
    } catch (err) {
      setFailure({
        message: err instanceof Error ? err.message : t("syncFailedToast"),
        retry: handleSyncCalendar,
      });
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
    setFailure(undefined);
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
        toast(t("releaseNoneToast"));
      } else if (importedTotal > 0) {
        toast(t("releaseImportedToast", { count: importedTotal }));
      } else if (awaitingCount > 0) {
        toast(
          t("releaseAwaitingToast", {
            checked: result.items.length,
            awaiting: awaitingCount,
          }),
        );
      } else if (errorCount > 0) {
        setFailure({
          message: t("releaseErrorToast", {
            checked: result.items.length,
            errors: errorCount,
          }),
          retry: handleCheckAllReleases,
        });
      } else {
        toast(t("releaseNoNewToast", { count: result.items.length }));
      }
    } catch (err) {
      setFailure({
        message: err instanceof Error ? err.message : t("releaseCheckFailedToast"),
        retry: handleCheckAllReleases,
      });
    } finally {
      setCheckingAll(false);
    }
  }

  async function handleCheckSingleRelease(item: ConferenceDeadlineItem) {
    if (checkingId || checkingAll) return;
    setFailure(undefined);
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
        setFailure({
          message: t("singleReleaseNotFoundToast", {
            title: item.title,
            year: String(item.year),
          }),
          retry: () => void handleCheckSingleRelease(item),
        });
        return;
      }
      await notifyIfImported(updated.importedCount);
      if (updated.importedCount > 0) {
        toast(
          t("singleReleaseImportedToast", {
            title: item.title,
            year: String(item.year),
            count: updated.importedCount,
          }),
        );
      } else if (updated.status === "awaiting_public_list") {
        toast(
          t("singleReleaseAwaitingToast", {
            title: item.title,
            year: String(item.year),
          }),
        );
      } else if (updated.status === "error") {
        setFailure({
          message: t("singleReleaseErrorToast", {
            title: item.title,
            year: String(item.year),
          }),
          retry: () => void handleCheckSingleRelease(item),
        });
      } else {
        toast(
          t("singleReleaseRefreshedToast", {
            title: item.title,
            year: String(item.year),
          }),
        );
      }
    } catch (err) {
      setFailure({
        message: err instanceof Error ? err.message : t("singleReleaseFailedToast"),
        retry: () => void handleCheckSingleRelease(item),
      });
    } finally {
      setCheckingId(null);
    }
  }

  async function handleToggleWatch(item: ConferenceDeadlineItem) {
    if (togglingId) return;
    const nextEnabled = !item.releaseWatch.enabled;
    setFailure(undefined);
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
          ? t("watchEnabledToast", { title: item.title, year: String(item.year) })
          : t("watchPausedToast", { title: item.title, year: String(item.year) }),
      );
    } catch (err) {
      setFailure({
        message: err instanceof Error ? err.message : t("watchToggleFailedToast"),
        retry: () => void handleToggleWatch(item),
      });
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
        <RefreshIcon pending={syncingCalendar} />
        <BusyLabel pending={syncingCalendar} idle={t("syncCalendarBtn")} busy={t("syncingBtn")} />
      </button>

      <button
        type="button"
        className={styles.toolbarBtn}
        disabled={checkingAll}
        data-deadlines-check-btn="true"
        onClick={() => void handleCheckAllReleases()}
      >
        <BusyIcon pending={checkingAll}><Radar aria-hidden /></BusyIcon>
        <BusyLabel pending={checkingAll} idle={t("checkReleasesBtn")} busy={t("checkingBtn")} />
      </button>

      <a
        href={icsHref}
        download="folio-deadlines.ics"
        className={styles.toolbarBtn}
        data-deadlines-ics-link="true"
      >
        <Download aria-hidden="true" />
        <span>{t("exportIcsBtn")}</span>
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

  if (!data || showSkeleton) {
    return (
      <>
        <ToolbarPortal>{toolbarActions}</ToolbarPortal>
        {showSkeleton && <ListSkeleton />}
      </>
    );
  }

  return (
    <>
      <ToolbarPortal>{toolbarActions}</ToolbarPortal>

      {failure && <InlineError {...failure} disabled={syncingCalendar || checkingAll || !!checkingId || !!togglingId} />}
      <div className={styles.scrollArea + " folio-reveal"} data-deadlines-view="true">
        <div className={styles.container}>
          <section
            className={styles.controlCard}
            aria-label={t("controlsAria")}
            data-deadlines-controls="true"
          >
            <div className={styles.summaryRow}>
              <div className={styles.summaryLeft}>
                <div
                  className="tabs"
                  role="group"
                  aria-label={t("scopeSwitchAria")}
                  data-deadlines-scope-tabs="true"
                >
                  <button
                    type="button"
                    aria-pressed={scope === "tracked"}
                    data-scope="tracked"
                    onClick={() => setScopeOverride("tracked")}
                  >
                    <StableLabel>{t("scopeTracked")}</StableLabel>
                    <span className={styles.scopeCount}>{summary.tracked}</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={scope === "all"}
                    data-scope="all"
                    onClick={() => setScopeOverride("all")}
                  >
                    <StableLabel>{t("scopeAll")}</StableLabel>
                    <span className={styles.scopeCount}>{summary.total}</span>
                  </button>
                </div>

                <div
                  className={styles.metricsStrip}
                  data-deadlines-summary="true"
                >
                  <span>
                    {t("summaryTotalEditions", { count: summary.scopedTotal })}
                  </span>
                  <span className={styles.metricSep} aria-hidden="true">
                    ·
                  </span>
                  <span>
                    {t("summaryTrackedCount", { count: summary.tracked })}
                  </span>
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
                    {t("summaryUpcomingPill", {
                      count: summary.upcomingSubmissions,
                    })}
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
                    {t("summaryAwaitingPill", {
                      count: summary.awaitingPublicList,
                    })}
                  </button>
                </div>
              </div>

              <Tooltip className={styles.tzNote} text={t("tzTooltip")}>{t("tzBadge")}</Tooltip>
            </div>

            <div className={styles.filterRow}>
              <div
                className="tabs"
                role="group"
                aria-label={t("stageFilterAria")}
                data-deadlines-stage-tabs="true"
              >
                {stageOptions.map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={stage === key}
                    data-stage-filter={key}
                    onClick={() => setStage(key)}
                  >
                    <StableLabel>{label}</StableLabel>
                  </button>
                ))}
              </div>

              <Select
                size="md"
                active={rank !== "all"}
                aria-label={t("rankFilterAria")}
                value={rank}
                data-deadlines-rank-select="true"
                onChange={(e) => setRank(e.target.value as DeadlineRankFilter)}
              >
                {rankOptions.map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </Select>

              <Select
                size="md"
                searchable
                active={category !== "all"}
                aria-label={t("categoryFilterAria")}
                value={category}
                data-deadlines-category-select="true"
                onChange={(e) =>
                  setCategory(e.target.value as DeadlineCategoryFilter)
                }
              >
                <option value="all">{t("allCategoriesOption")}</option>
                {CategorySchema.options.map((cat) => (
                  <option key={cat} value={cat}>
                    {formatCategoryLabel(cat, locale)}
                  </option>
                ))}
              </Select>

              <label className={`search ${styles.searchInput}`}>
                <Search aria-hidden="true" />
                <input
                  type="search"
                  aria-label={t("searchAria")}
                  placeholder={t("searchPlaceholder")}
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
                  {t("reset")}
                </button>
              )}
            </div>
          </section>

          {visibleItems.length === 0 ? (
            scope === "tracked" && summary.tracked === 0 && !hasActiveFilter ? (
              <Empty
                icon={<CalendarDays size={36} className="accent" />}
                title={t("emptyTrackedTitle")}
                description={t("emptyTrackedDesc")}
              >
                <div className="flex flex-wrap justify-center gap-2">
                  <button
                    type="button"
                    className="primary"
                    onClick={() => setScopeOverride("all")}
                  >
                    {t("viewAllConfsBtn")}
                  </button>
                  {onSwitchToCoverage && (
                    <button
                      type="button"
                      className="secondary"
                      onClick={onSwitchToCoverage}
                    >
                      {t("goToCoverageBtn")}
                    </button>
                  )}
                </div>
              </Empty>
            ) : (
              <Empty
                icon={<Calendar size={34} className="accent" />}
                title={t("emptyMatchTitle")}
                description={t("emptyMatchDesc")}
              >
                <button
                  type="button"
                  className="secondary"
                  onClick={resetFilters}
                >
                  {t("resetFiltersBtn")}
                </button>
              </Empty>
            )
          ) : (
            <div className={styles.list} data-deadlines-list="true">
              {visibleItems.map((item) => {
                const rankBadge = formatRankBadge(item, locale);
                const countdown = formatCountdownBadge(
                  item,
                  undefined,
                  locale,
                );
                const releaseStatus = formatReleaseWatchStatus(
                  item,
                  undefined,
                  locale,
                );
                const nodes = buildTimelineNodes(
                  item.milestones,
                  undefined,
                  locale,
                );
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
                            {t("trackedTag")}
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
                              title={t("deferredTooltip")}
                            >
                              {releaseStatus.deferredHint}
                            </span>
                          )}
                        </div>

                        <span className={styles.switchLabel}>
                          <span>{t("releaseWatchLabel")}</span>
                          <button
                            type="button"
                            role="switch"
                            aria-label={t("releaseWatchAria", {
                              title: item.title,
                              year: String(item.year),
                            })}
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
                            {t("acceptRatePrefix", {
                              rate: item.acceptRateSummary,
                            })}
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
                          {t("timelinePendingNote")}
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
                          <BusyIcon pending={isCheckingThis}><Radar aria-hidden /></BusyIcon>
                          <BusyLabel pending={isCheckingThis} idle={t("checkReleasesBtn")} busy={t("checkingBtn")} />
                        </button>

                        {item.websiteUrl && (
                          <a
                            href={item.websiteUrl}
                            target="_blank"
                            rel="noreferrer"
                            className={styles.extLink}
                          >
                            <span>{t("websiteLink")}</span>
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
