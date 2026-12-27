"use client";

import { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  CircleAlert,
  FolderInput,
  HardDrive,
  LoaderCircle,
  Lock,
  Play,
  RotateCcw,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { z } from "zod";
import {
  legacyCleanupResponse,
  legacyCopiesResponseSchema,
} from "@/shared/legacy-copies";
import { useT } from "@/i18n/client/use-t";
import { libraryFetch, request, useResource } from "../api";
import { Dialog, useToast } from "../ui/feedback";
import { useDesktop } from "./desktop";
import styles from "./settings-cards.module.css";

function formatCopyBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

const workspaceImportStatusSchema = z.object({
  origin: z.string(),
  jobsPaused: z.boolean(),
  rollbackAvailable: z.boolean().optional(),
  runId: z.string().nullable(),
  pendingReview: z.number(),
});

export function importActions(
  status: z.infer<typeof workspaceImportStatusSchema> | undefined,
  activatedRunId?: string,
) {
  if (!status) return {};
  if (activatedRunId && activatedRunId !== status.runId) {
    return status.rollbackAvailable === undefined
      ? { rollbackRunId: activatedRunId }
      : {};
  }
  const canRollback =
    status.rollbackAvailable ?? (status.jobsPaused || !!activatedRunId);
  return {
    rollbackRunId: canRollback ? status.runId : null,
    pausedRunId: status.jobsPaused ? status.runId : null,
  };
}

const inspectResultSchema = z.object({
  sourceHandle: z.string(),
  version: z.number(),
  counts: z.record(z.string(), z.number()),
});

const startResultSchema = z.object({
  jobId: z.string(),
});

const jobStatusSchema = z.object({
  jobId: z.string(),
  status: z.string(),
  runId: z.string().optional(),
  counts: z.record(z.string(), z.number()).optional(),
  attachments: z.number().optional(),
});

const switchResultSchema = z.object({
  ok: z.boolean(),
  runId: z.string().optional(),
  restartRequired: z.boolean().optional(),
});

export function LegacyImportCard() {
  const t = useT("settings");
  const toast = useToast();
  const desktopRes = useDesktop();
  const isDesktop = Boolean(desktopRes.data?.desktop);

  const copyKindLabels = {
    restored_copy: t("copyKindRestored"),
    staged_candidate: t("copyKindStaged"),
    rolled_back: t("copyKindRolledBack"),
  } as const;

  const protectReasonLabels = {
    active: t("protectActive"),
    rollback_chain: t("protectRollbackChain"),
    in_progress: t("protectInProgress"),
  } as const;

  const statusRes = useResource(
    isDesktop ? "/api/desktop/import/status" : null,
    workspaceImportStatusSchema,
  );
  const copiesRes = useResource(
    isDesktop ? "/api/desktop/import/copies" : null,
    legacyCopiesResponseSchema,
  );

  const [step, setStep] = useState<
    "idle" | "inspecting" | "inspected" | "staging" | "ready" | "activated"
  >("idle");
  const [inspectData, setInspectData] = useState<z.infer<
    typeof inspectResultSchema
  > | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [staged, setStaged] = useState<{
    runId: string;
    counts: Record<string, number>;
    attachments: number;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [cleaningCopies, setCleaningCopies] = useState(false);
  const [confirmCleanupOpen, setConfirmCleanupOpen] = useState(false);
  const [deselectedIds, setDeselectedIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(
    null,
  );
  const pollTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
      }
    };
  }, []);

  if (!isDesktop) {
    return (
      <article
        className={styles.providerCard}
        aria-label={t("legacyImportAria")}
        data-legacy-import-card="web-note"
      >
        <div className={styles.providerHeader}>
          <div className={styles.providerTitleWrap}>
            <h3 className={styles.providerName}>
              <span className="inline-flex items-center gap-1.5">
                <FolderInput size={16} className="accent" aria-hidden="true" />
                {t("legacyImportTitle")}
              </span>
            </h3>
            <span className={styles.statusPill} data-state="none">
              {t("desktopOnlyBadge")}
            </span>
          </div>
        </div>
        <p className="muted text-[12.5px] leading-relaxed">
          {t("legacyWebNote")}
        </p>
      </article>
    );
  }

  async function handleInspect() {
    if (busy) return;
    setBusy(true);
    setStep("inspecting");
    setFeedback(null);
    try {
      const res = await request(
        "/api/desktop/import/inspect",
        inspectResultSchema,
        "POST",
        {},
      );
      setInspectData(res);
      setStep("inspected");
    } catch (error) {
      setStep("idle");
      setFeedback({
        ok: false,
        text: error instanceof Error ? error.message : t("legacyInspectError"),
      });
    } finally {
      setBusy(false);
    }
  }

  async function pollJob(id: string) {
    try {
      const res = await request(
        `/api/desktop/import/status?jobId=${encodeURIComponent(id)}`,
        jobStatusSchema,
      );
      if (res.status === "ready" && res.runId) {
        setStaged({
          runId: res.runId,
          counts: res.counts ?? {},
          attachments: res.attachments ?? 0,
        });
        setStep("ready");
        setJobId(null);
        setFeedback({
          ok: true,
          text: t("legacyStagedSuccess", { count: res.attachments ?? 0 }),
        });
        return;
      }
      if (res.status === "failed" || res.status === "cancelled") {
        setStep("idle");
        setJobId(null);
        setFeedback({
          ok: false,
          text:
            res.status === "cancelled"
              ? t("legacyCancelled")
              : t("legacyVerifyFailed"),
        });
        return;
      }
      pollTimerRef.current = window.setTimeout(() => void pollJob(id), 700);
    } catch {
      setStep("idle");
      setJobId(null);
      setFeedback({ ok: false, text: t("legacyProgressError") });
    }
  }

  async function handleStartStage() {
    if (!inspectData || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const started = await request(
        "/api/desktop/import/start",
        startResultSchema,
        "POST",
        { sourceHandle: inspectData.sourceHandle },
      );
      setJobId(started.jobId);
      setStep("staging");
      void pollJob(started.jobId);
    } catch (error) {
      setFeedback({
        ok: false,
        text: error instanceof Error ? error.message : t("legacyStartError"),
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleCancelStage() {
    if (!jobId) return;
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    await libraryFetch("/api/desktop/import/cancel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jobId }),
    }).catch(() => {});
    setJobId(null);
    setStep("idle");
    setFeedback({ ok: false, text: t("legacyCancelled") });
  }

  async function handleActivate(runId: string) {
    if (busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      await request(
        "/api/desktop/import/activate",
        switchResultSchema,
        "POST",
        { runId },
      );
      setStep("activated");
      await statusRes.mutate();
      toast(t("legacyActivatedToast"));
      setFeedback({
        ok: true,
        text: t("legacyActivatedFeedback"),
      });
    } catch (error) {
      setFeedback({
        ok: false,
        text: error instanceof Error ? error.message : t("legacyActivateError"),
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleRollback(runId: string) {
    if (busy || runId !== rollbackRunId) return;
    setBusy(true);
    setFeedback(null);
    try {
      await request(
        "/api/desktop/import/rollback",
        switchResultSchema,
        "POST",
        { runId },
      );
      setStep("idle");
      await statusRes.mutate();
      toast(t("legacyRolledBackToast"));
      setFeedback({
        ok: true,
        text: t("legacyRolledBackFeedback"),
      });
    } catch (error) {
      setFeedback({
        ok: false,
        text: error instanceof Error ? error.message : t("legacyRollbackError"),
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleResumeJobs(runId: string) {
    if (busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      await request(
        "/api/desktop/import/resume",
        switchResultSchema,
        "POST",
        { runId, confirm: true },
      );
      await statusRes.mutate();
      toast(t("legacyResumedToast"));
      setFeedback({
        ok: true,
        text: t("legacyResumedFeedback"),
      });
    } catch (error) {
      setFeedback({
        ok: false,
        text: error instanceof Error ? error.message : t("legacyResumeError"),
      });
    } finally {
      setBusy(false);
    }
  }

  const wsStatus = statusRes.data;
  const { rollbackRunId, pausedRunId } = importActions(
    wsStatus,
    step === "activated" ? staged?.runId : undefined,
  );
  const copies = copiesRes.data?.copies ?? [];
  const reclaimableCopies = copies.filter((copy) => !copy.protected);
  const selectedCleanupCopies = reclaimableCopies.filter(
    (copy) => !deselectedIds.has(copy.id),
  );
  const selectedCleanupBytes = selectedCleanupCopies.reduce(
    (sum, copy) => sum + copy.sizeBytes,
    0,
  );

  function toggleCopySelection(copyId: string) {
    setDeselectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(copyId)) next.delete(copyId);
      else next.add(copyId);
      return next;
    });
  }

  async function handleConfirmCleanup() {
    if (cleaningCopies || selectedCleanupCopies.length === 0) return;
    setCleaningCopies(true);
    try {
      const result = await request(
        "/api/desktop/import/cleanup",
        legacyCleanupResponse,
        "POST",
        {
          ids: selectedCleanupCopies.map((c) => c.id),
          confirm: true,
        },
      );
      setConfirmCleanupOpen(false);
      setDeselectedIds(new Set());
      await copiesRes.mutate();
      if (result.deletedIds.length > 0) {
        toast(
          t("cleanupCleanedToast", {
            count: result.deletedIds.length,
            size: formatCopyBytes(result.freedBytes),
          }),
        );
      } else {
        toast(t("cleanupNoneToast"));
      }
    } catch (error) {
      toast(
        error instanceof Error ? error.message : t("cleanupFailedToast"),
        true,
      );
    } finally {
      setCleaningCopies(false);
    }
  }

  return (
    <article
      className={styles.providerCard}
      aria-label={t("legacyImportAria")}
      data-legacy-import-card="true"
    >
      <div className={styles.providerHeader}>
        <div className={styles.providerTitleWrap}>
          <h3 className={styles.providerName}>
            <span className="inline-flex items-center gap-1.5">
              <FolderInput size={16} className="accent" aria-hidden="true" />
              {t("legacyImportTitle")}
            </span>
          </h3>
          <span
            className={styles.statusPill}
            data-state={wsStatus?.jobsPaused ? "warn" : "ready"}
          >
            {wsStatus?.jobsPaused
              ? t("legacyPausedBadge")
              : t("legacyReadonlyBadge")}
          </span>
        </div>
      </div>

      <p className="muted text-[12.5px] leading-relaxed">{t("legacyDesc")}</p>

      {wsStatus?.runId && wsStatus.rollbackAvailable === false && (
        <p className="muted text-[12.5px] leading-relaxed">
          {t("legacyCrossGenRollbackNote")}
        </p>
      )}

      {pausedRunId && wsStatus && (
        <div
          className={styles.pausedBanner}
          role="status"
          data-import-jobs-paused="true"
        >
          <div className={styles.pausedBannerLead}>
            <CircleAlert aria-hidden="true" />
            <span>
              {t("legacyPausedBanner")}
              {wsStatus.pendingReview > 0
                ? t("legacyPausedIsolatedSuffix", {
                    count: wsStatus.pendingReview,
                  })
                : ""}
              {t("legacyPausedVerifySuffix")}
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="primary"
              disabled={busy}
              data-import-resume-btn="true"
              onClick={() => void handleResumeJobs(pausedRunId)}
            >
              <Play size={13} aria-hidden="true" />
              {t("legacyResumeBtn")}
            </button>
            {rollbackRunId && (
              <button
                type="button"
                className="secondary"
                disabled={busy}
                data-import-rollback-btn="true"
                onClick={() => void handleRollback(rollbackRunId)}
              >
                <RotateCcw size={13} aria-hidden="true" />
                {t("legacyRollbackBtn")}
              </button>
            )}
          </div>
        </div>
      )}

      {step === "inspected" && inspectData && (
        <div
          className={styles.testFeedback}
          data-ok="true"
          data-import-inspect-report="true"
        >
          <strong>
            {t("legacyInspectedHeader", { version: inspectData.version })}
          </strong>
          <div className="flex flex-wrap gap-3 text-[12px] muted">
            <span>
              {t("legacyStatPapers", { count: inspectData.counts.papers ?? 0 })}
            </span>
            <span>
              {t("legacyStatNotes", { count: inspectData.counts.notes ?? 0 })}
            </span>
            <span>
              {t("legacyStatHighlights", {
                count: inspectData.counts.highlights ?? 0,
              })}
            </span>
            <span>
              {t("legacyStatVenues", { count: inspectData.counts.venues ?? 0 })}
            </span>
            <span>
              {t("legacyStatScholars", {
                count: inspectData.counts.scholars ?? 0,
              })}
            </span>
          </div>
        </div>
      )}

      {step === "staging" && (
        <div className={styles.testFeedback} role="status">
          <LoaderCircle size={14} className="animate-spin" />
          <span>{t("legacyStagingProgress")}</span>
        </div>
      )}

      {step === "ready" && staged && (
        <div
          className={styles.testFeedback}
          data-ok="true"
          data-import-staged-report="true"
        >
          <span className="inline-flex items-center gap-1.5 font-medium">
            <ShieldCheck size={14} aria-hidden="true" />
            {t("legacyStagedSummary", {
              papers: staged.counts.papers ?? 0,
              notes: staged.counts.notes ?? 0,
              attachments: staged.attachments,
            })}
          </span>
        </div>
      )}

      {feedback && (
        <div
          className={styles.testFeedback}
          data-ok={feedback.ok ? "true" : "false"}
          role={feedback.ok ? "status" : "alert"}
        >
          {feedback.ok ? (
            <CheckCircle2 size={14} aria-hidden="true" />
          ) : (
            <CircleAlert size={14} aria-hidden="true" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      <div className={styles.cardActions}>
        <div className={styles.actionGroup}>
          {(step === "idle" || step === "inspected") && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              data-import-inspect-btn="true"
              onClick={() => void handleInspect()}
            >
              <FolderInput size={14} aria-hidden="true" />
              {step === "inspected"
                ? t("legacyReselectBtn")
                : t("legacySelectInspectBtn")}
            </button>
          )}

          {step === "inspected" && inspectData && (
            <button
              type="button"
              className="primary"
              disabled={busy}
              data-import-start-btn="true"
              onClick={() => void handleStartStage()}
            >
              {t("legacyStartCopyBtn")}
            </button>
          )}

          {step === "staging" && (
            <button
              type="button"
              className="secondary"
              data-import-cancel-btn="true"
              onClick={() => void handleCancelStage()}
            >
              <X size={14} aria-hidden="true" />
              {t("legacyCancelImportBtn")}
            </button>
          )}

          {step === "ready" && staged && (
            <button
              type="button"
              className="primary"
              disabled={busy}
              data-import-activate-btn="true"
              onClick={() => void handleActivate(staged.runId)}
            >
              <ShieldCheck size={14} aria-hidden="true" />
              {t("legacyActivateBtn")}
            </button>
          )}

          {!pausedRunId && rollbackRunId && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              data-import-rollback-btn="true"
              onClick={() => void handleRollback(rollbackRunId)}
            >
              <RotateCcw size={14} aria-hidden="true" />
              {t("legacyRollbackBtn")}
            </button>
          )}
        </div>
      </div>

      {copies.length > 0 && (
        <div
          className={styles.copiesPanel}
          data-legacy-copies-panel="true"
          aria-label={t("copiesPanelAria")}
        >
          <div className={styles.copiesHeader}>
            <span className={styles.copiesTitle}>
              <HardDrive size={14} aria-hidden="true" />
              {t("copiesPanelTitle", { count: copies.length })}
            </span>
            <span
              className={styles.statusPill}
              data-state={
                (copiesRes.data?.reclaimableBytes ?? 0) > 0 ? "saved" : "none"
              }
              data-reclaimable-bytes={copiesRes.data?.reclaimableBytes ?? 0}
            >
              {(copiesRes.data?.reclaimableBytes ?? 0) > 0
                ? t("copiesReclaimableBadge", {
                    size: formatCopyBytes(copiesRes.data!.reclaimableBytes),
                  })
                : t("copiesAllProtectedBadge")}
            </span>
          </div>

          <ul className={styles.copiesList} aria-label={t("copiesListAria")}>
            {copies.map((copy) => {
              const checked = !copy.protected && !deselectedIds.has(copy.id);
              const protectLabel = copy.protectReason
                ? protectReasonLabels[copy.protectReason]
                : t("protectDefault");
              const kindLabel = copyKindLabels[copy.kind];
              return (
                <li
                  key={copy.id}
                  className={styles.copyRow}
                  data-copy-id={copy.id}
                  data-copy-protected={copy.protected ? "true" : "false"}
                >
                  <label className={styles.copyCheckLabel}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={copy.protected || cleaningCopies}
                      aria-label={t("copySelectAria", {
                        kind: kindLabel,
                        id: copy.id,
                      })}
                      onChange={() => toggleCopySelection(copy.id)}
                    />
                    <span className={styles.copyMain}>
                      <span className={styles.copyNameRow}>
                        <strong>{kindLabel}</strong>
                        <code className={styles.copyIdCode}>
                          {copy.id.slice(0, 18)}…
                        </code>
                        {copy.protected && (
                          <span
                            className={styles.copyProtectBadge}
                            data-protect-reason={copy.protectReason}
                          >
                            <Lock size={10} aria-hidden="true" />
                            {protectLabel}
                          </span>
                        )}
                      </span>
                      <span className={styles.copyMeta}>
                        {formatCopyBytes(copy.sizeBytes)}
                        {copy.paperCount !== undefined
                          ? ` · ${t("copyPaperCount", { count: copy.paperCount })}`
                          : ""}
                        {copy.createdAt
                          ? ` · ${copy.createdAt.slice(0, 10)}`
                          : ""}
                      </span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>

          {reclaimableCopies.length > 0 && (
            <div className={styles.copiesFooter}>
              <span className="muted text-[11.5px]">
                {t("copiesFooterNote")}
              </span>
              <button
                type="button"
                className="secondary"
                disabled={
                  cleaningCopies || selectedCleanupCopies.length === 0
                }
                data-legacy-cleanup-btn="true"
                onClick={() => setConfirmCleanupOpen(true)}
              >
                <Trash2 size={13} aria-hidden="true" />
                {t("cleanupBtn", {
                  size: formatCopyBytes(selectedCleanupBytes),
                })}
              </button>
            </div>
          )}
        </div>
      )}

      {confirmCleanupOpen && (
        <Dialog
          title={t("cleanupDialogTitle")}
          close={() => {
            if (!cleaningCopies) setConfirmCleanupOpen(false);
          }}
        >
          <p className="muted leading-relaxed">
            {t("cleanupDialogBodyBefore", {
              count: selectedCleanupCopies.length,
            })}{" "}
            <strong>{formatCopyBytes(selectedCleanupBytes)}</strong>
            {t("cleanupDialogBodyAfter")}
          </p>
          <footer>
            <button
              type="button"
              className="secondary"
              disabled={cleaningCopies}
              onClick={() => setConfirmCleanupOpen(false)}
            >
              {t("cancel")}
            </button>
            <button
              type="button"
              className="danger"
              disabled={cleaningCopies}
              data-legacy-cleanup-confirm="true"
              onClick={() => void handleConfirmCleanup()}
            >
              {cleaningCopies ? t("cleaningUp") : t("cleanupConfirmBtn")}
            </button>
          </footer>
        </Dialog>
      )}
    </article>
  );
}
