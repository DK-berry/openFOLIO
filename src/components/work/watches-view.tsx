"use client";
import { localizeStarterDirection } from "../onboarding/topic-direction";

import { useLocale } from "@/i18n/client/provider";
import { useWorkT } from "./messages";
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
  fetchWatchDelta,
  fetchWorkItems,
  fetchWatches,
  patchWatchBinding,
  previewWatchScope,
  workLabels,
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
  const t = useWorkT();
  const { locale } = useLocale();
  const { DELTA_CHANGE_LABELS, WATCH_SCHEDULE_LABELS, WATCH_SOURCE_LABELS } = workLabels(t);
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
  const options: { id: string; name: string; displayName?: string }[] | undefined =
    sourceType === "direction"
      ? directionsRes.data?.filter((d) => d.enabled).map((d) => ({
          ...d,
          displayName: localizeStarterDirection(d, locale).name,
        }))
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
        reason: t("chooseScope"),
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
        reason: t("previewFailed"),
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
      toast(t("watchCreated"));
    } catch {
      toast(t("watchCreateFailed"), true);
    } finally {
      setSavingWatch(false);
    }
  }

  async function handleToggleWatch(watch: WatchBindingViewV1) {
    try {
      await patchWatchBinding(watch.id, { enabled: !watch.enabled });
      await watchesRes.mutate();
    } catch {
      toast(t("watchToggleFailed"), true);
    }
  }

  async function handleChangeSchedule(
    watch: WatchBindingViewV1,
    nextSchedule: WatchBindingViewV1["schedule"],
  ) {
    try {
      await patchWatchBinding(watch.id, { schedule: nextSchedule });
      await watchesRes.mutate();
      toast(t("frequencySaved"));
    } catch {
      toast(t("frequencyFailed"), true);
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
        [watchId]: { loading: false, error: t("deltaFailed") },
      }));
    }
  }

  const watches = watchesRes.data ?? [];

  return (
    <div className={styles.workRoot} data-watches-view="true">
      <div className={styles.topBar}>
        <div className={styles.topBarTitle}>
          <Bell size={14} aria-hidden="true" />
          <span>{t("watches")}</span>
        </div>
        <div className={styles.topBarActions}>
          <button
            type="button"
            className={styles.compactBtn}
            aria-label={t("refreshWatches")}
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
            <span>{creating ? t("collapse") : t("newWatch")}</span>
          </button>
        </div>
      </div>

      <div className={styles.scrollBody}>
        {creating && (
          <div className={styles.sectionBox} data-watch-create-form="true">
            <div className={styles.wizardField}>
              <label htmlFor="watch-name-input">{t("watchName")}</label>
              <input
                id="watch-name-input"
                maxLength={120}
                className={styles.textInput}
                placeholder={t("watchNameHint")}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </div>

            <div className={styles.wizardField}>
              <span className={styles.wizardFieldTitle}>{t("scopeSource")}</span>
              <Select
                size="sm"
                fullWidth
                aria-label={t("scopeSource")}
                disabled={previewing || savingWatch}
                value={sourceType}
                onChange={(event) => {
                  setSourceType(event.target.value as WatchBindingViewV1["sourceType"]);
                  setSourceId("");
                  setPreviewResult(null);
                }}
              >
                <option value="direction">{t("direction")}</option>
                <option value="library_view">{t("libraryView")}</option>
                <option value="work_artifact">{t("taskResult")}</option>
              </Select>
            </div>

            <div className={styles.wizardField}>
              <span className={styles.wizardFieldTitle}>{t("target")}</span>
              {options?.length ? (
                <Select
                  size="sm"
                  fullWidth
                  aria-label={t("choose") + WATCH_SOURCE_LABELS[sourceType]}
                  disabled={previewing || savingWatch}
                  value={target?.id ?? ""}
                  onChange={(event) => {
                    setSourceId(event.target.value);
                    setPreviewResult(null);
                  }}
                >
                  {!target && <option value="">{t("chooseAgain")}</option>}
                  {options.map((dir) => (
                    <option key={dir.id} value={dir.id}>
                      {dir.displayName ?? dir.name}
                    </option>
                  ))}
                </Select>
              ) : (
                <span className="muted">
                  {directionsRes.error || viewsRes.error || itemsRes.error
                    ? t("readFailed")
                    : options
                      ? t("noOptions") +
                        WATCH_SOURCE_LABELS[sourceType] +
                        t("createFirst")
                      : t("reading")}
                </span>
              )}
            </div>

            <div className={styles.wizardField}>
              <span className={styles.wizardFieldTitle}>{t("frequency")}</span>
              <Select
                size="sm"
                fullWidth
                aria-label={t("frequency")}
                value={schedule}
                onChange={(event) =>
                  setSchedule(event.target.value as WatchBindingViewV1["schedule"])
                }
              >
                <option value="on_change">{t("onChange")}</option>
                <option value="daily">{t("daily")}</option>
                <option value="weekly">{t("weekly")}</option>
              </Select>
            </div>

            {previewResult && (
              <div className={styles.gateImpact} data-watch-preview-result="true">
                {previewResult.valid ? (
                  <span>
                    <strong>{t("readOnlyPreview")}</strong>{t("matchedPapers", { count: previewResult.matchedCount })}
                  </span>
                ) : (
                  <span>{locale === "en-US" ? t("invalidScope") : previewResult.reason ?? t("invalidScope")}</span>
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
                <span>{previewing ? t("previewing") : t("previewScope")}</span>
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
                <span>{savingWatch ? t("saving") : t("createWatch")}</span>
              </button>
            </div>
          </div>
        )}

        {!watchesRes.data && !watchesRes.error ? (
          <div className={styles.emptyState}>
            <LoaderCircle size={18} className="animate-spin" aria-hidden="true" />
            <span>{t("loadingWatches")}</span>
          </div>
        ) : watchesRes.error && !watchesRes.data ? (
          <p role="alert" className={styles.conflictBanner}>
            {t("watchLoadFailed")}
          </p>
        ) : watches.length === 0 ? (
          <div className={styles.emptyState} data-watches-empty="true">
            <strong>{t("noWatches")}</strong>
            <span>
              {t("watchesHint")}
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
                          {t("changeTotal", { count: watch.pendingDeltaCount })}
                        </span>
                      )}
                    </div>
                  </div>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={watch.enabled}
                    aria-label={t("toggleWatch", { value: watch.name })}
                    className="switch"
                    onClick={() => void handleToggleWatch(watch)}
                  />
                </div>

                {watch.pausedReason && (
                  <small className="muted">{t("pausedReason")}{locale === "en-US" ? t("watchHold") : watch.pausedReason}</small>
                )}

                <div className={styles.watchControls}>
                  <Select
                    size="sm"
                    aria-label={t("changeFrequency", { value: watch.name })}
                    value={watch.schedule}
                    onChange={(event) =>
                      void handleChangeSchedule(
                        watch,
                        event.target.value as WatchBindingViewV1["schedule"],
                      )
                    }
                  >
                    <option value="on_change">{t("onChange")}</option>
                    <option value="daily">{t("daily")}</option>
                    <option value="weekly">{t("weekly")}</option>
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
                    <span>{t("latestChanges")}</span>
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
                        <span>{t("noChanges")}</span>
                      </div>
                    ) : (
                      <>
                        <div className={styles.deltaCounts}>
                          <div className={styles.deltaStat}>
                            <strong>{delta.addedCount}</strong>
                            <small>{t("added")}</small>
                          </div>
                          <div className={styles.deltaStat}>
                            <strong>{delta.changedCount}</strong>
                            <small>{t("changed")}</small>
                          </div>
                          <div className={styles.deltaStat}>
                            <strong>{delta.awaitingReviewCount}</strong>
                            <small>{t("needsReview")}</small>
                          </div>
                          <div className={styles.deltaStat}>
                            <strong>{delta.gaps.length}</strong>
                            <small>{t("gap")}</small>
                          </div>
                        </div>

                        {delta.summaryLines.length > 0 && (
                          <div className="muted" style={{ fontSize: 12 }}>
                            {delta.summaryLines.join(" ")}
                          </div>
                        )}

                        {delta.gaps.length > 0 && (
                          <div className={styles.gateImpact}>
                            <strong>{t("missingInfo")}</strong>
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
                                      item.target === "triage"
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
