"use client";

import { stepLabel } from "@/i18n/messages/work/presentation";
import { formatFor } from "@/i18n/core/format";
import type { Locale } from "@/i18n/core/locale";
import { useLocale } from "@/i18n/client/provider";
import { useWorkT } from "./messages";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeft,
  CheckCircle2,
  Circle,
  ClipboardList,
  FileSpreadsheet,
  LoaderCircle,
  Plus,
  RefreshCw,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import type {
  EvidenceTableArtifactV1,
  WorkEventItemV1,
  WorkItemSnapshotV1,
} from "@/shared/work-items-v1";
import { useToast } from "../ui/feedback";
import { EvidenceArtifactDrawer } from "./evidence-artifact-drawer";
import { NeedsYouGateCard } from "./needs-you-gate-card";
import { WorkItemWizard } from "./work-item-wizard";
import { useWorkItemsSummary } from "./use-work-items-summary";
import {
  cancelWorkItem,
  fetchWorkArtifact,
  fetchWorkItemDetail,
  fetchWorkItemEvents,
  isActiveWorkState,
  workLabels,
} from "./work-api";
import styles from "./work.module.css";

const TONE_CLASS = {
  progress: styles.toneProgress,
  warning: styles.toneWarning,
  success: styles.toneSuccess,
  neutral: styles.toneNeutral,
  danger: styles.toneDanger,
} as const;

function formatShortTime(iso: string, locale: Locale): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  return formatFor(locale).date(ts, {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function WorkItemsView({ onNavigate }: { onNavigate: (path: string) => void }) {
  const { locale } = useLocale();
  const t = useWorkT();
  const { CHANNEL_CLASS_LABELS, METERING_CONFIDENCE_LABELS, WORK_STATE_META, WORK_STEP_STATE_LABELS, WORK_TEMPLATE_LABELS } = workLabels(t);
  const toast = useToast();
  const [creating, setCreating] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<{
    item: WorkItemSnapshotV1;
    artifact?: EvidenceTableArtifactV1;
  } | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [events, setEvents] = useState<WorkEventItemV1[]>([]);
  const lastSeqRef = useRef(0);
  const detailRequest = useRef<AbortController | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [openArtifact, setOpenArtifact] = useState<EvidenceTableArtifactV1 | null>(null);
  const [loadingArtifact, setLoadingArtifact] = useState(false);

  const listRes = useWorkItemsSummary(15_000);

  const refreshList = listRes.mutate;
  useEffect(() => () => detailRequest.current?.abort(), []);

  const loadDetail = useCallback(
    async (id: string) => {
      detailRequest.current?.abort();
      const controller = new AbortController();
      detailRequest.current = controller;
      setDetailLoading(true);
      try {
        const res = await fetchWorkItemDetail(id, controller.signal);
        if (controller.signal.aborted) return false;
        setDetail(res);
        return true;
      } catch {
        if (!controller.signal.aborted) toast(t("taskFailed"), true);
        return false;
      } finally {
        if (!controller.signal.aborted) setDetailLoading(false);
      }
    },
    [toast, t],
  );

  const openWorkItem = useCallback(
    (id: string | null) => {
      detailRequest.current?.abort();
      setDetailLoading(false);
      setOpenArtifact(null);
      setDetail(null);
      setSelectedId(id);
      setEvents([]);
      lastSeqRef.current = 0;
      if (id) void loadDetail(id);
    },
    [loadDetail],
  );

  // Event-driven incremental reconnect polling for active work items (survives restart/reload)
  const activeItemState = detail?.item.holdReason ? undefined : detail?.item.state;
  useEffect(() => {
    if (!selectedId || !activeItemState || !isActiveWorkState(activeItemState)) {
      return;
    }
    const controller = new AbortController();
    let polling = false;
    const poll = async () => {
      if (polling || document.hidden) return;
      polling = true;
      try {
        const res = await fetchWorkItemEvents(
          selectedId,
          lastSeqRef.current,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        if (res.resetRequired || res.events.length > 0) {
          // Advance only after the snapshot succeeds. The reset page replaces
          // the previous log and may legitimately use a smaller cursor.
          if (!(await loadDetail(selectedId)) || controller.signal.aborted) return;
          lastSeqRef.current = res.latestSeq;
          setEvents((prev) => {
            if (res.resetRequired) return res.events.slice(-40);
            const seen = new Set(prev.map((e) => e.seq));
            const merged = [...prev];
            for (const ev of res.events) {
              if (!seen.has(ev.seq)) merged.push(ev);
            }
            return merged.slice(-40);
          });
          await refreshList();
        }
      } catch {
        // Keep polling gently on transient disconnect
      } finally {
        polling = false;
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 3500);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [activeItemState, refreshList, loadDetail, selectedId]);

  async function handleCancelItem(itemId: string) {
    if (cancelling) return;
    setCancelling(true);
    try {
      const updated = await cancelWorkItem(itemId);
      detailRequest.current?.abort();
      setDetailLoading(false);
      setDetail((prev) => (prev?.item.id === itemId ? { ...prev, item: updated } : prev));
      await listRes.mutate();
      toast(t("taskCancelled"));
    } catch {
      toast(t("cancelFailed"), true);
    } finally {
      setCancelling(false);
    }
  }

  async function handleOpenArtifact(artifactId: string) {
    setLoadingArtifact(true);
    try {
      const loaded = await fetchWorkArtifact(artifactId);
      setOpenArtifact(loaded);
    } catch {
      toast(t("loadFailed"), true);
    } finally {
      setLoadingArtifact(false);
    }
  }

  if (creating) {
    return (
      <WorkItemWizard
        onCancel={() => setCreating(false)}
        onCreated={(item) => {
          detailRequest.current?.abort();
          setEvents([]);
          lastSeqRef.current = 0;
          setCreating(false);
          setSelectedId(item.id);
          setDetail({ item });
          void listRes.mutate();
          toast(t("started"));
        }}
      />
    );
  }

  if (selectedId && detail?.item.id === selectedId) {
    const item = detail.item;
    const stepNames = new Map(item.steps.map(step => [step.stepKey, stepLabel(step, t)]));
    const stateMeta = item.holdReason
      ? { label: t("paused"), tone: "neutral" as const }
      : WORK_STATE_META[item.state];
    const digest = item.template === "delta_digest";
    const progressPct =
      item.totalSteps > 0
        ? Math.min(100, Math.round((item.completedSteps / item.totalSteps) * 100))
        : 0;

    return (
      <div className={styles.workRoot} data-work-item-detail={item.id}>
        <div className={styles.topBar}>
          <button
            type="button"
            className={styles.compactBtn}
            onClick={() => openWorkItem(null)}
          >
            <ArrowLeft aria-hidden="true" />
            <span>{t("allTasks")}</span>
          </button>

          <div className={styles.topBarActions}>
            <span className={`${styles.statusPill} ${TONE_CLASS[stateMeta.tone]}`}>
              {stateMeta.label}
            </span>
            <button
              type="button"
              className={styles.compactBtn}
              aria-label={t("refreshTask")}
              onClick={() => void loadDetail(item.id)}
            >
              <RefreshCw
                className={detailLoading ? "animate-spin" : ""}
                aria-hidden="true"
              />
            </button>
            {isActiveWorkState(item.state) && (
              <button
                type="button"
                className={`${styles.compactBtn} ${styles.compactBtnDanger}`}
                disabled={cancelling}
                data-work-cancel-btn="true"
                onClick={() => void handleCancelItem(item.id)}
              >
                <span>{cancelling ? t("cancelling") : t("cancel")}</span>
              </button>
            )}
          </div>
        </div>

        <div className={styles.scrollBody}>
          <div>
            <h3 className={styles.itemTitle}>{item.title}</h3>
            <div className={styles.itemMeta} style={{ marginTop: 4 }}>
              <span>{WORK_TEMPLATE_LABELS[item.template]}</span>
              {!digest && <span>· {t("paperTotal", { count: item.paperCount })}</span>}
              <span>{t("plan")}{item.planRev}</span>
            </div>
            {item.intent && (
              <p className="muted" style={{ marginTop: 6, fontSize: 12.2 }}>
                {item.intent}
              </p>
            )}
          </div>

          <div className={styles.progressTrack} aria-label={t("progress")}>
            <div
              className={`${styles.progressFill} ${
                item.state === "needs_you" || item.state === "partial"
                  ? styles.progressFillWarning
                  : item.state === "delivered"
                    ? styles.progressFillSuccess
                    : ""
              }`}
              style={{ width: `${progressPct}%` }}
            />
          </div>

          {item.holdReason && <p className={styles.gateImpact}>{locale === "en-US" ? t("taskHold") : item.holdReason}</p>}
          {item.openGates.map((gate) => (
            <NeedsYouGateCard
              key={`${gate.gateId}:${gate.revision}:${gate.planRev}`}
              gate={gate}
              onResolved={(updatedItem) => {
                detailRequest.current?.abort();
                setDetailLoading(false);
                setDetail((prev) =>
                  prev?.item.id === updatedItem.id
                    ? { ...prev, item: updatedItem }
                    : prev,
                );
                void listRes.mutate();
                toast(
                  updatedItem.state === "cancelled"
                    ? t("taskCancelled")
                    : updatedItem.state === "delivered"
                      ? t("deliveredByDecision")
                      : t("continuing"),
                );
              }}
              onRefreshRequested={async () => {
                toast(t("changedReview"), true);
                await loadDetail(item.id);
                await listRes.mutate();
              }}
            />
          ))}

          {item.latestArtifactId && (
            <div className={styles.artifactLaunchCard} data-work-artifact-card="true">
              <div className={styles.artifactLaunchText}>
                <strong>
                  {digest
                    ? t("digestReady")
                    : item.openGates.length
                      ? t("draftReady")
                      : t("tableReady")}
                </strong>
                <small>
                  {digest ? t("viewDigest") : t("viewEvidence")}{t("exportHint")}
                </small>
              </div>
              <button
                type="button"
                className={`${styles.compactBtn} ${styles.compactBtnPrimary}`}
                disabled={loadingArtifact}
                data-work-open-artifact-btn="true"
                onClick={() => void handleOpenArtifact(item.latestArtifactId!)}
              >
                {loadingArtifact ? (
                  <LoaderCircle className="animate-spin" aria-hidden="true" />
                ) : (
                  <FileSpreadsheet aria-hidden="true" />
                )}
                <span>{t("viewResults")}</span>
              </button>
            </div>
          )}

          {item.errorSummary && (
            <div className={styles.conflictBanner} role="alert">
              <XCircle size={14} className="shrink-0 mt-0.5" aria-hidden="true" />
              <span>{item.errorSummary}</span>
            </div>
          )}

          <div className={styles.sectionBox}>
            <div className={styles.sectionLabel}>
              <span>{t("steps")}</span>
              <span>
                {item.completedSteps} / {item.totalSteps}
              </span>
            </div>
            <ol className={styles.stepList}>
              {item.steps.map((step) => (
                <li key={step.stepKey} className={styles.stepRow}>
                  {step.state === "succeeded" ? (
                    <CheckCircle2
                      size={14}
                      style={{ color: "var(--emerald)", marginTop: 2 }}
                      aria-hidden="true"
                    />
                  ) : step.state === "running" ? (
                    <LoaderCircle
                      size={14}
                      className="animate-spin"
                      style={{ color: "var(--accent)", marginTop: 2 }}
                      aria-hidden="true"
                    />
                  ) : step.state === "waiting_gate" ? (
                    <ShieldAlert
                      size={14}
                      style={{ color: "var(--amber)", marginTop: 2 }}
                      aria-hidden="true"
                    />
                  ) : step.state === "failed" ? (
                    <XCircle
                      size={14}
                      style={{ color: "var(--danger)", marginTop: 2 }}
                      aria-hidden="true"
                    />
                  ) : (
                    <Circle
                      size={14}
                      style={{ color: "var(--muted)", marginTop: 2 }}
                      aria-hidden="true"
                    />
                  )}
                  <div className={styles.stepText}>
                    <div className={styles.stepTitleRow}>
                      <strong>{stepLabel(step, t)}</strong>
                      <small>{WORK_STEP_STATE_LABELS[step.state]}</small>
                    </div>
                    {step.summary && (
                      <span className={styles.stepSummary}>{step.summary}</span>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          </div>

          <div className={styles.sectionBox}>
            <div className={styles.sectionLabel}>
              <span>{t("usage")}</span>
              <span>{METERING_CONFIDENCE_LABELS[item.usage.meteringConfidence]}</span>
            </div>
            <div className={styles.usageGrid}>
              <div className={styles.usageMetric}>
                <small>{t("calls")}</small>
                <strong>
                  {item.usage.callsUsed} / {item.usage.maxCalls}
                </strong>
              </div>
              <div className={styles.usageMetric}>
                <small>{t("channel")}</small>
                <strong>{CHANNEL_CLASS_LABELS[item.usage.channelClass]}</strong>
              </div>
            </div>
          </div>

          {events.length > 0 && (
            <div className={styles.sectionBox}>
              <div className={styles.sectionLabel}>
                <span>{t("history")}</span>
                <span>{t("resumable")}</span>
              </div>
              <ul className={styles.eventList}>
                {events.map((ev) => (
                  <li key={ev.seq} className={styles.eventItem}>
                    <span>{["started", "recovered"].includes(ev.kind)
                      ? stepNames.get(ev.summary) ?? ev.summary
                      : ev.summary}</span>
                    <span className={styles.eventTime}>
                      {formatShortTime(ev.createdAt, locale)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {openArtifact &&
          typeof document !== "undefined" &&
          createPortal(
            <EvidenceArtifactDrawer
              artifact={openArtifact}
              onNavigate={onNavigate}
              onClose={() => setOpenArtifact(null)}
            />,
            document.body,
          )}
      </div>
    );
  }

  const items = listRes.data?.items ?? [];
  const openGateCount = listRes.data?.openGateCount ?? 0;

  return (
    <div className={styles.workRoot} data-work-items-view="true">
      <div className={styles.topBar}>
        <div className={styles.topBarTitle}>
          <ClipboardList size={14} aria-hidden="true" />
          <span>{t("tasks")}</span>
          {openGateCount > 0 && (
            <span className={`${styles.statusPill} ${styles.toneWarning}`}>
              {t("decisions", { count: openGateCount })}
            </span>
          )}
        </div>

        <div className={styles.topBarActions}>
          <button
            type="button"
            className={styles.compactBtn}
            aria-label={t("refreshList")}
            onClick={() => void listRes.mutate()}
          >
            <RefreshCw
              className={listRes.isValidating ? "animate-spin" : ""}
              aria-hidden="true"
            />
          </button>
          <button
            type="button"
            className={`${styles.compactBtn} ${styles.compactBtnPrimary}`}
            data-work-new-btn="true"
            onClick={() => setCreating(true)}
          >
            <Plus aria-hidden="true" />
            <span>{t("newTask")}</span>
          </button>
        </div>
      </div>

      <div className={styles.scrollBody}>
        {!listRes.data && !listRes.error ? (
          <div className={styles.emptyState}>
            <LoaderCircle size={18} className="animate-spin" aria-hidden="true" />
            <span>{t("syncing")}</span>
          </div>
        ) : listRes.error && !listRes.data ? (
          <p role="alert" className={styles.conflictBanner}>
            {t("refreshLibrary")}
          </p>
        ) : items.length === 0 ? (
          <div className={styles.emptyState} data-work-empty="true">
            <strong>{t("noTasks")}</strong>
            <span>
              {t("taskHint")}
            </span>
            <button
              type="button"
              className={`${styles.compactBtn} ${styles.compactBtnPrimary}`}
              onClick={() => setCreating(true)}
            >
              <Plus aria-hidden="true" />
              <span>{t("firstTask")}</span>
            </button>
          </div>
        ) : (
          items.map((item) => {
            const meta = item.holdReason
              ? { label: t("paused"), tone: "neutral" as const }
              : WORK_STATE_META[item.state];
            const pct =
              item.totalSteps > 0
                ? Math.min(100, Math.round((item.completedSteps / item.totalSteps) * 100))
                : 0;
            return (
              <button
                key={item.id}
                type="button"
                className={`${styles.itemCard} ${
                  item.openGates.length > 0 ? styles.itemCardNeedsYou : ""
                }`}
                data-work-item-card={item.id}
                onClick={() => openWorkItem(item.id)}
              >
                <div className={styles.itemCardHead}>
                  <span className={styles.itemTitle}>{item.title}</span>
                  <span className={`${styles.statusPill} ${TONE_CLASS[meta.tone]}`}>
                    {meta.label}
                  </span>
                </div>
                <div className={styles.itemMeta}>
                  <span>{WORK_TEMPLATE_LABELS[item.template]}</span>
                  {item.template === "evidence_table" && (
                    <span>· {t("paperTotal", { count: item.paperCount })}</span>
                  )}
                  <span>
                    · {item.completedSteps}/{item.totalSteps} {t("stepUnit")}
                  </span>
                </div>
                <div className={styles.progressTrack}>
                  <div
                    className={`${styles.progressFill} ${
                      item.state === "needs_you" || item.state === "partial"
                        ? styles.progressFillWarning
                        : item.state === "delivered"
                          ? styles.progressFillSuccess
                          : ""
                    }`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
