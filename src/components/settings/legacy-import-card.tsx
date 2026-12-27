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

const COPY_KIND_LABELS = {
  restored_copy: "恢复文库副本",
  staged_candidate: "暂存迁移副本",
  rolled_back: "已回滚副本",
} as const;

const PROTECT_REASON_LABELS = {
  active: "当前使用中",
  rollback_chain: "回滚链受保护",
  in_progress: "进行中",
} as const;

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
  // The managed engine switches libraries only after restart. Its flag
  // describes the active run, never a different staged candidate.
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
  const toast = useToast();
  const desktopRes = useDesktop();
  const isDesktop = Boolean(desktopRes.data?.desktop);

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
        aria-label="无损导入旧版 openFOLIO 文库"
        data-legacy-import-card="web-note"
      >
        <div className={styles.providerHeader}>
          <div className={styles.providerTitleWrap}>
            <h3 className={styles.providerName}>
              <span className="inline-flex items-center gap-1.5">
                <FolderInput size={16} className="accent" aria-hidden="true" />
                无损导入旧版文库
              </span>
            </h3>
            <span className={styles.statusPill} data-state="none">
              仅桌面端可用
            </span>
          </div>
        </div>
        <p className="muted text-[12.5px] leading-relaxed">
          通过桌面应用打开 openFOLIO 时，可在此一键只读导入旧版数据目录并进行双端 SHA-256 校验；当前浏览器模式仅访问本地启动目录。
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
        text:
          error instanceof Error
            ? error.message
            : "未能读取所选目录，请确认该目录包含有效的旧版 app.db。",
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
          text: `只读复制与双端 SHA-256 核验已通过（${res.attachments ?? 0} 份附件），原目录完好无损。`,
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
              ? "已取消本次导入。"
              : "复制或校验未通过（可能源库正在写入），请关闭旧应用后重试。",
        });
        return;
      }
      pollTimerRef.current = window.setTimeout(() => void pollJob(id), 700);
    } catch {
      setStep("idle");
      setJobId(null);
      setFeedback({ ok: false, text: "无法读取导入进度，请重试。" });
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
        text:
          error instanceof Error
            ? error.message
            : "启动导入失败（选择目录 5 分钟后需重新选择）。",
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
    setFeedback({ ok: false, text: "已取消旧版文库导入。" });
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
      toast("导入文库已设为活动库，请重启应用生效");
      setFeedback({
        ok: true,
        text: "原桌面文库已保留。请完全退出并重新打开 openFOLIO，再核对导入的文献和笔记。",
      });
    } catch (error) {
      setFeedback({
        ok: false,
        text: error instanceof Error ? error.message : "激活导入文库失败，请重试。",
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
      toast("已回滚到原桌面文库，请重启应用生效");
      setFeedback({
        ok: true,
        text: "已恢复原桌面文库指针，请完全退出并重新打开 openFOLIO。",
      });
    } catch (error) {
      setFeedback({
        ok: false,
        text: error instanceof Error ? error.message : "回滚失败，请重试。",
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
      toast("已确认恢复后台定时调度，请重启应用生效");
      setFeedback({
        ok: true,
        text: "请重启 openFOLIO 恢复后台调度。旧任务仍保持隔离，原有跟进范围需重新确认。",
      });
    } catch (error) {
      setFeedback({
        ok: false,
        text: error instanceof Error ? error.message : "恢复调度失败，请重试。",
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
          `已清理 ${result.deletedIds.length} 个未引用副本，释放 ${formatCopyBytes(result.freedBytes)}`,
        );
      } else {
        toast("未删除任何副本（所选副本受保护或已被清理）");
      }
    } catch (error) {
      toast(
        error instanceof Error ? error.message : "清理未引用副本失败，请重试",
        true,
      );
    } finally {
      setCleaningCopies(false);
    }
  }

  return (
    <article
      className={styles.providerCard}
      aria-label="无损导入旧版 openFOLIO 文库"
      data-legacy-import-card="true"
    >
      <div className={styles.providerHeader}>
        <div className={styles.providerTitleWrap}>
          <h3 className={styles.providerName}>
            <span className="inline-flex items-center gap-1.5">
              <FolderInput size={16} className="accent" aria-hidden="true" />
              无损导入旧版文库
            </span>
          </h3>
          <span
            className={styles.statusPill}
            data-state={wsStatus?.jobsPaused ? "warn" : "ready"}
          >
            {wsStatus?.jobsPaused ? "导入库 · 调度已暂停" : "只读安全迁移"}
          </span>
        </div>
      </div>

      <p className="muted text-[12.5px] leading-relaxed">
        从旧版 openFOLIO 数据目录只读复制文献、笔记、高亮、PDF 与剪藏至独立新文库，全程进行表摘要与双端 SHA-256 核验，绝不修改原目录；账号与 API 密钥不随数据迁移。
      </p>

      {wsStatus?.runId && wsStatus.rollbackAvailable === false && (
        <p className="muted text-[12.5px] leading-relaxed">
          跨版本回退时，请先完全退出新版，另存完整文库目录，再用旧版应用打开原文库。两版的新增内容和修改不会自动合并。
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
              当前处于导入文库，后台自动调度默认暂停以防旧任务误运行
              {wsStatus.pendingReview > 0
                ? `（已隔离 ${wsStatus.pendingReview} 条历史未完成任务）`
                : ""}
              。核对文献与笔记无误后可恢复自动调度。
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
              确认恢复后台调度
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
                回滚到原桌面文库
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
          <strong>已校验源目录（架构版本 {inspectData.version}）</strong>
          <div className="flex flex-wrap gap-3 text-[12px] muted">
            <span>文献 {inspectData.counts.papers ?? 0} 篇</span>
            <span>笔记 {inspectData.counts.notes ?? 0} 篇</span>
            <span>高亮 {inspectData.counts.highlights ?? 0} 条</span>
            <span>刊会 {inspectData.counts.venues ?? 0} 个</span>
            <span>学者 {inspectData.counts.scholars ?? 0} 位</span>
          </div>
        </div>
      )}

      {step === "staging" && (
        <div className={styles.testFeedback} role="status">
          <LoaderCircle size={14} className="animate-spin" />
          <span>正在只读复制数据库、重建全文索引并逐文件校验 SHA-256…</span>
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
            暂存核验通过 · 文献 {staged.counts.papers ?? 0} 篇 · 笔记{" "}
            {staged.counts.notes ?? 0} 篇 · 附件 {staged.attachments} 份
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
              {step === "inspected" ? "重新选择目录" : "选择并检查旧版目录"}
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
              开始只读复制与校验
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
              取消导入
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
              启用导入文库（重启后生效）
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
              回滚到原桌面文库
            </button>
          )}
        </div>
      </div>

      {/* Unused Legacy & Restored Library Copies Storage Management */}
      {copies.length > 0 && (
        <div
          className={styles.copiesPanel}
          data-legacy-copies-panel="true"
          aria-label="迁移与恢复副本磁盘占用"
        >
          <div className={styles.copiesHeader}>
            <span className={styles.copiesTitle}>
              <HardDrive size={14} aria-hidden="true" />
              迁移与恢复副本空间（共 {copies.length} 份）
            </span>
            <span
              className={styles.statusPill}
              data-state={
                (copiesRes.data?.reclaimableBytes ?? 0) > 0 ? "saved" : "none"
              }
              data-reclaimable-bytes={copiesRes.data?.reclaimableBytes ?? 0}
            >
              {(copiesRes.data?.reclaimableBytes ?? 0) > 0
                ? `可释放 ${formatCopyBytes(copiesRes.data!.reclaimableBytes)}`
                : "均受保护 · 无需清理"}
            </span>
          </div>

          <ul className={styles.copiesList} aria-label="副本列表">
            {copies.map((copy) => {
              const checked = !copy.protected && !deselectedIds.has(copy.id);
              const protectLabel = copy.protectReason
                ? PROTECT_REASON_LABELS[copy.protectReason]
                : "受保护";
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
                      aria-label={`选择清理 ${COPY_KIND_LABELS[copy.kind]} ${copy.id}`}
                      onChange={() => toggleCopySelection(copy.id)}
                    />
                    <span className={styles.copyMain}>
                      <span className={styles.copyNameRow}>
                        <strong>{COPY_KIND_LABELS[copy.kind]}</strong>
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
                          ? ` · ${copy.paperCount} 篇文献`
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
                受保护的活动文库与回滚链不可勾选删除，安全边界不受影响。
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
                清理未引用副本（{formatCopyBytes(selectedCleanupBytes)}）
              </button>
            </div>
          )}
        </div>
      )}

      {confirmCleanupOpen && (
        <Dialog
          title="确认清理未引用副本"
          close={() => {
            if (!cleaningCopies) setConfirmCleanupOpen(false);
          }}
        >
          <p className="muted leading-relaxed">
            将永久删除所选 {selectedCleanupCopies.length} 份未引用迁移/恢复副本（预计释放{" "}
            <strong>{formatCopyBytes(selectedCleanupBytes)}</strong>
            ）。删除后无法撤销，所选副本中若包含独立改动也将一并移除；当前活动文库与回滚保护链不会受到任何影响。
          </p>
          <footer>
            <button
              type="button"
              className="secondary"
              disabled={cleaningCopies}
              onClick={() => setConfirmCleanupOpen(false)}
            >
              取消
            </button>
            <button
              type="button"
              className="danger"
              disabled={cleaningCopies}
              data-legacy-cleanup-confirm="true"
              onClick={() => void handleConfirmCleanup()}
            >
              {cleaningCopies ? "清理中…" : "确认永久清理"}
            </button>
          </footer>
        </Dialog>
      )}
    </article>
  );
}
