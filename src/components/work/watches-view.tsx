"use client";

import { useState } from "react";
import useSWR from "swr";
import { Bell, Eye, LoaderCircle, Plus, RefreshCw, X } from "lucide-react";
import { directionList } from "@/shared";
import { countedView } from "@/shared/library-views";
import type { DigestDeltaV1, WatchBindingViewV1 } from "@/shared/work-items-v1";
import { useResource } from "../api";
import { useToast } from "../ui/feedback";
import { Select } from "../ui/select";
import {
  createWatchBinding,
  DELTA_CHANGE_LABELS,
  fetchWatchDelta,
  fetchWorkItems,
  fetchWatches,
  patchWatchBinding,
  previewWatchScope,
  WATCH_SCHEDULE_LABELS,
  WATCH_SOURCE_LABELS,
} from "./work-api";
import styles from "./work.module.css";

const DELTA_TONE_CLASS = {
  added: styles.toneProgress,
  ready: styles.toneSuccess,
  accepted: styles.cellEdited,
  removed: styles.toneNeutral,
  gap: styles.toneWarning,
} as const;

export function WatchesView({ onNavigate }: { onNavigate: (path: string) => void }) {
  const toast = useToast();
  const watchesRes = useSWR("/api/watches", () => fetchWatches(), {
    shouldRetryOnError: false,
    refreshInterval: 15000,
  });

  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [sourceType, setSourceType] =
    useState<WatchBindingViewV1["sourceType"]>("direction");
  const [sourceId, setSourceId] = useState("");
  const directionsRes = useResource(
    creating && sourceType === "direction" ? "/api/directions" : null,
    directionList,
  );
  const viewsRes = useResource(
    creating && sourceType === "library_view" ? "/api/library-views" : null,
    countedView.array(),
  );
  const itemsRes = useSWR(
    creating && sourceType === "work_artifact" ? "/api/work-items" : null,
    () => fetchWorkItems(),
  );
  const options =
    sourceType === "direction"
      ? directionsRes.data?.filter((d) => d.enabled)
      : sourceType === "library_view"
        ? viewsRes.data
        : itemsRes.data?.items.flatMap((item) =>
            item.latestArtifactId && item.template === "evidence_table"
              ? [{ id: item.latestArtifactId, name: item.title }]
              : [],
          );
  const target = sourceId ? options?.find((o) => o.id === sourceId) : options?.[0];
  const [schedule, setSchedule] = useState<WatchBindingViewV1["schedule"]>("on_change");
  const [previewResult, setPreviewResult] = useState<{
    valid: boolean;
    matchedCount: number;
    reason?: string;
  } | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [savingWatch, setSavingWatch] = useState(false);

  const [deltaByWatch, setDeltaByWatch] = useState<
    Record<string, { loading: boolean; data?: DigestDeltaV1; error?: string }>
  >({});

  async function handlePreview() {
    const resolvedSource = target?.id;
    if (!resolvedSource) {
      setPreviewResult({
        valid: false,
        matchedCount: 0,
        reason: "请先选择要跟进的对象。",
      });
      return;
    }
    setPreviewing(true);
    try {
      const res = await previewWatchScope({
        sourceType,
        sourceId: resolvedSource,
        name: name.trim() || undefined,
      });
      setPreviewResult(res);
    } catch {
      setPreviewResult({
        valid: false,
        matchedCount: 0,
        reason: "预览失败，请刷新文库后重试。",
      });
    } finally {
      setPreviewing(false);
    }
  }

  async function handleCreateWatch() {
    const resolvedSource = target?.id;
    if (!resolvedSource || savingWatch) return;
    setSavingWatch(true);
    try {
      const fallbackName = target.name.slice(0, 120);
      await createWatchBinding({
        name: name.trim() || fallbackName,
        sourceType,
        sourceId: resolvedSource,
        schedule,
      });
      setCreating(false);
      setSourceId("");
      setName("");
      setPreviewResult(null);
      await watchesRes.mutate();
      toast("变更订阅已创建");
    } catch {
      toast("创建订阅失败，请重试", true);
    } finally {
      setSavingWatch(false);
    }
  }

  async function handleToggleWatch(watch: WatchBindingViewV1) {
    try {
      await patchWatchBinding(watch.id, { enabled: !watch.enabled });
      await watchesRes.mutate();
    } catch {
      toast("更新订阅状态失败", true);
    }
  }

  async function handleChangeSchedule(
    watch: WatchBindingViewV1,
    nextSchedule: WatchBindingViewV1["schedule"],
  ) {
    try {
      await patchWatchBinding(watch.id, { schedule: nextSchedule });
      await watchesRes.mutate();
      toast("检查频率已更新");
    } catch {
      toast("更新频率失败", true);
    }
  }

  async function handleInspectDelta(watchId: string) {
    setDeltaByWatch((prev) => ({
      ...prev,
      [watchId]: { loading: true, data: prev[watchId]?.data },
    }));
    try {
      const delta = await fetchWatchDelta(watchId);
      setDeltaByWatch((prev) => ({
        ...prev,
        [watchId]: { loading: false, data: delta },
      }));
    } catch {
      setDeltaByWatch((prev) => ({
        ...prev,
        [watchId]: { loading: false, error: "暂无法读取差量，请稍后重试" },
      }));
    }
  }

  const watches = watchesRes.data ?? [];

  return (
    <div className={styles.workRoot} data-watches-view="true">
      <div className={styles.topBar}>
        <div className={styles.topBarTitle}>
          <Bell size={14} aria-hidden="true" />
          <span>增量订阅</span>
        </div>
        <div className={styles.topBarActions}>
          <button
            type="button"
            className={styles.compactBtn}
            aria-label="刷新订阅"
            onClick={() => void watchesRes.mutate()}
          >
            <RefreshCw
              className={watchesRes.isValidating ? "animate-spin" : ""}
              aria-hidden="true"
            />
          </button>
          <button
            type="button"
            className={`${styles.compactBtn} ${creating ? "" : styles.compactBtnPrimary}`}
            data-watch-new-btn="true"
            onClick={() => setCreating((prev) => !prev)}
          >
            {creating ? <X aria-hidden="true" /> : <Plus aria-hidden="true" />}
            <span>{creating ? "收起" : "新建订阅"}</span>
          </button>
        </div>
      </div>

      <div className={styles.scrollBody}>
        {creating && (
          <div className={styles.sectionBox} data-watch-create-form="true">
            <div className={styles.wizardField}>
              <label htmlFor="watch-name-input">订阅名称</label>
              <input
                id="watch-name-input"
                maxLength={120}
                className={styles.textInput}
                placeholder="例如：主攻方向新增与全文补齐"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </div>

            <div className={styles.wizardField}>
              <span className={styles.wizardFieldTitle}>观察范围来源</span>
              <Select
                size="sm"
                fullWidth
                aria-label="观察范围来源"
                disabled={previewing || savingWatch}
                value={sourceType}
                onChange={(event) => {
                  setSourceType(event.target.value as WatchBindingViewV1["sourceType"]);
                  setSourceId("");
                  setPreviewResult(null);
                }}
              >
                <option value="direction">研究方向</option>
                <option value="library_view">文献视图</option>
                <option value="work_artifact">工单成果</option>
              </Select>
            </div>

            <div className={styles.wizardField}>
              <span className={styles.wizardFieldTitle}>目标对象</span>
              {options?.length ? (
                <Select
                  size="sm"
                  fullWidth
                  aria-label={"选择" + WATCH_SOURCE_LABELS[sourceType]}
                  disabled={previewing || savingWatch}
                  value={target?.id ?? ""}
                  onChange={(event) => {
                    setSourceId(event.target.value);
                    setPreviewResult(null);
                  }}
                >
                  {!target && <option value="">请重新选择对象</option>}
                  {options.map((dir) => (
                    <option key={dir.id} value={dir.id}>
                      {dir.name}
                    </option>
                  ))}
                </Select>
              ) : (
                <span className="muted">
                  {directionsRes.error || viewsRes.error || itemsRes.error
                    ? "读取失败，请刷新文库。"
                    : options
                      ? "暂无可选" +
                        WATCH_SOURCE_LABELS[sourceType] +
                        "，请先创建或启用。"
                      : "正在读取…"}
                </span>
              )}
            </div>

            <div className={styles.wizardField}>
              <span className={styles.wizardFieldTitle}>跟进频率</span>
              <Select
                size="sm"
                fullWidth
                aria-label="跟进频率"
                value={schedule}
                onChange={(event) =>
                  setSchedule(event.target.value as WatchBindingViewV1["schedule"])
                }
              >
                <option value="on_change">变更时触发</option>
                <option value="daily">每日检查</option>
                <option value="weekly">每周检查</option>
              </Select>
            </div>

            {previewResult && (
              <div className={styles.gateImpact} data-watch-preview-result="true">
                {previewResult.valid ? (
                  <span>
                    <strong>只读预览</strong>当前范围匹配{" "}
                    <strong>{previewResult.matchedCount}</strong>{" "}
                    篇文献，创建前不会触发任何后台作业。
                  </span>
                ) : (
                  <span>{previewResult.reason ?? "范围无效，请调整后重试。"}</span>
                )}
              </div>
            )}

            <div className={styles.gateFooter}>
              <button
                type="button"
                className={styles.compactBtn}
                disabled={previewing || savingWatch || !target}
                data-watch-preview-btn="true"
                onClick={() => void handlePreview()}
              >
                <Eye aria-hidden="true" />
                <span>{previewing ? "预览中…" : "预览范围"}</span>
              </button>
              <button
                type="button"
                className={`${styles.compactBtn} ${styles.compactBtnPrimary}`}
                disabled={
                  savingWatch || previewing || !target || previewResult?.valid === false
                }
                data-watch-submit-btn="true"
                onClick={() => void handleCreateWatch()}
              >
                <span>{savingWatch ? "保存中…" : "创建订阅"}</span>
              </button>
            </div>
          </div>
        )}

        {!watchesRes.data && !watchesRes.error ? (
          <div className={styles.emptyState}>
            <LoaderCircle size={18} className="animate-spin" aria-hidden="true" />
            <span>正在加载增量订阅…</span>
          </div>
        ) : watchesRes.error && !watchesRes.data ? (
          <p role="alert" className={styles.conflictBanner}>
            订阅读取失败，请刷新文库后重试。
          </p>
        ) : watches.length === 0 ? (
          <div className={styles.emptyState} data-watches-empty="true">
            <strong>暂无增量订阅</strong>
            <span>
              绑定一个研究方向或已保存视图，只在出现新增论文、补齐原文或待核对变化时静默记录差量。
            </span>
          </div>
        ) : (
          watches.map((watch) => {
            const deltaState = deltaByWatch[watch.id];
            const delta = deltaState?.data;
            const hasChanges =
              delta &&
              (delta.addedCount > 0 ||
                delta.changedCount > 0 ||
                delta.removedCount > 0 ||
                delta.awaitingReviewCount > 0 ||
                delta.items.length > 0 ||
                delta.gaps.length > 0);

            return (
              <article
                key={watch.id}
                className={styles.watchCard}
                data-watch-card={watch.id}
              >
                <div className={styles.watchHead}>
                  <div>
                    <div className={styles.itemTitle}>{watch.name}</div>
                    <div className={styles.itemMeta}>
                      <span>{WATCH_SOURCE_LABELS[watch.sourceType]}</span>
                      <span>· {WATCH_SCHEDULE_LABELS[watch.schedule]}</span>
                      {watch.pendingDeltaCount > 0 && (
                        <span className={`${styles.statusPill} ${styles.toneProgress}`}>
                          {watch.pendingDeltaCount} 条变更
                        </span>
                      )}
                    </div>
                  </div>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={watch.enabled}
                    aria-label={`开关订阅：${watch.name}`}
                    className="switch"
                    onClick={() => void handleToggleWatch(watch)}
                  />
                </div>

                {watch.pausedReason && (
                  <small className="muted">已暂停：{watch.pausedReason}</small>
                )}

                <div className={styles.watchControls}>
                  <Select
                    size="sm"
                    aria-label={`调整 ${watch.name} 的检查频率`}
                    value={watch.schedule}
                    onChange={(event) =>
                      void handleChangeSchedule(
                        watch,
                        event.target.value as WatchBindingViewV1["schedule"],
                      )
                    }
                  >
                    <option value="on_change">变更时触发</option>
                    <option value="daily">每日检查</option>
                    <option value="weekly">每周检查</option>
                  </Select>

                  <button
                    type="button"
                    className={styles.compactBtn}
                    disabled={deltaState?.loading}
                    data-watch-delta-btn={watch.id}
                    onClick={() => void handleInspectDelta(watch.id)}
                  >
                    {deltaState?.loading ? (
                      <LoaderCircle className="animate-spin" aria-hidden="true" />
                    ) : (
                      <Eye aria-hidden="true" />
                    )}
                    <span>查看最新差量</span>
                  </button>
                </div>

                {deltaState?.error && (
                  <small role="alert" style={{ color: "var(--danger)" }}>
                    {deltaState.error}
                  </small>
                )}

                {delta && (
                  <div className={styles.deltaCard} data-watch-delta-card={watch.id}>
                    {!hasChanges ? (
                      <div className={styles.emptyState} style={{ padding: "12px 8px" }}>
                        <span>当前观察窗口内暂无新增或变更记录。</span>
                      </div>
                    ) : (
                      <>
                        <div className={styles.deltaCounts}>
                          <div className={styles.deltaStat}>
                            <strong>{delta.addedCount}</strong>
                            <small>新增</small>
                          </div>
                          <div className={styles.deltaStat}>
                            <strong>{delta.changedCount}</strong>
                            <small>补齐/变更</small>
                          </div>
                          <div className={styles.deltaStat}>
                            <strong>{delta.awaitingReviewCount}</strong>
                            <small>待核对</small>
                          </div>
                          <div className={styles.deltaStat}>
                            <strong>{delta.gaps.length}</strong>
                            <small>缺口</small>
                          </div>
                        </div>

                        {delta.summaryLines.length > 0 && (
                          <div className="muted" style={{ fontSize: 12 }}>
                            {delta.summaryLines.join(" ")}
                          </div>
                        )}

                        {delta.gaps.length > 0 && (
                          <div className={styles.gateImpact}>
                            <strong>缺口提示</strong>
                            {delta.gaps.join("；")}
                          </div>
                        )}

                        {delta.items.map((item) => {
                          const tag = DELTA_CHANGE_LABELS[item.changeType];
                          return (
                            <div
                              key={`${item.paperId}:${item.changeType}`}
                              className={styles.deltaItemRow}
                            >
                              <span
                                className={`${styles.cellTag} ${DELTA_TONE_CLASS[tag.tone]}`}
                              >
                                {tag.label}
                              </span>
                              <div className={styles.deltaItemMain}>
                                <button
                                  type="button"
                                  className={styles.deltaPaperLink}
                                  disabled={item.changeType === "removed"}
                                  onClick={() =>
                                    onNavigate(
                                      item.reason.includes("尚未入库")
                                        ? "/triage"
                                        : `/reader/${encodeURIComponent(item.paperId)}`,
                                    )
                                  }
                                >
                                  {item.title}
                                </button>
                                <small className="muted">{item.reason}</small>
                              </div>
                            </div>
                          );
                        })}
                      </>
                    )}
                  </div>
                )}
              </article>
            );
          })
        )}
      </div>
    </div>
  );
}
