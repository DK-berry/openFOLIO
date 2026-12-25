"use client";

import { useRef, useState } from "react";
import { Check, CloudUpload } from "lucide-react";
import useSWR from "swr";
import { z } from "zod";
import { request } from "@/components/api";
import { LoadError, Loading } from "@/components/ui/feedback";
import { Select } from "@/components/ui/select";
import type { BackupStatus, BackupSummary } from "@/server/backup";
import { LegacyImportCard } from "./legacy-import-card";
import styles from "./settings-cards.module.css";

const endpoint = "/api/backup";
const statusSchema = z.custom<BackupStatus>();
const summarySchema = z.custom<BackupSummary>();
const dateFormat = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "medium",
  timeStyle: "short",
});

function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

export function BackupCard() {
  const { data, error, mutate } = useSWR(
    endpoint,
    (url) => request(url, statusSchema),
    {
      shouldRetryOnError: false,
      refreshInterval: (status) => (status?.running ? 1000 : 0),
    },
  );
  const [snapshot, setSnapshot] = useState("");
  const [draft, setDraft] = useState<string>();
  const [pending, setPending] = useState<"backup" | "path" | "auto" | "restore">();
  const busyRef = useRef(false);
  const [feedback, setFeedback] = useState<{ message: string; ok: boolean }>();

  const config = data?.config;
  const target = config?.targetDir ?? "";
  const path = draft ?? target;
  const dirty = path.trim() !== target;
  const cloudDrive = Boolean(data?.candidates.includes(target));
  const status =
    cloudDrive && data?.available
      ? "云盘已就绪"
      : target && !cloudDrive
        ? "自定义目录"
        : "未检测到云盘";
  const running = pending === "backup" || data?.running;

  async function restoreCopy() {
    if (busyRef.current || !snapshot || !window.confirm("将校验快照并在重启后进入恢复副本。原文库保留，当前未备份的变更不会出现在副本中。继续？")) return;
    busyRef.current = true;
    setPending("restore");
    try {
      const restored = await request(endpoint, z.object({library:z.string()}), "PUT", {snapshot,confirm:true});
      setFeedback({ok:true,message:`恢复成功，请完全退出并重启以打开 ${restored.library}。原库保留，退出后移走数据目录中的 active-library 文件可回到最初文库。`});
    } catch (error) {
      setFeedback({ok:false,message:error instanceof Error ? error.message : "恢复失败，原库未更改"});
    } finally {
      busyRef.current = false;
      setPending(undefined);
    }
  }

  async function save(patch: { targetDir: string } | { autoEnabled: boolean }) {
    if (pending || running || busyRef.current) return;
    busyRef.current = true;
    const savingPath = "targetDir" in patch;
    setPending(savingPath ? "path" : "auto");
    setFeedback(undefined);
    try {
      const updated = await request(endpoint, statusSchema, "PATCH", patch);
      await mutate(updated, false);
      if (savingPath) {
        setDraft(undefined);
        setFeedback({ ok: true, message: "备份目录已保存" });
      }
    } catch (error) {
      setFeedback({
        ok: false,
        message: error instanceof Error ? error.message : "无法保存备份设置",
      });
    } finally {
      busyRef.current = false;
      setPending(undefined);
    }
  }

  async function backup() {
    if (pending || running || busyRef.current) return;
    busyRef.current = true;
    setPending("backup");
    setFeedback(undefined);
    try {
      const result = await request(endpoint, summarySchema, "POST");
      setFeedback({
        ok: true,
        message: `备份成功 · 数据库 ${fileSize(result.dbBytes)} · 新增 ${result.copiedPdfs} 份 PDF · 跳过 ${result.skippedPdfs} 份`,
      });
    } catch (error) {
      setFeedback({
        ok: false,
        message: error instanceof Error ? error.message : "备份失败，请重试",
      });
    } finally {
      await mutate().catch(() => undefined);
      busyRef.current = false;
      setPending(undefined);
    }
  }

  return (
    <section
      id="backup"
      className={`${styles.hubSection} ${styles.backupSection}`}
      aria-labelledby="backup-title"
    >
      <div className={styles.sectionLead}>
        <h2 id="backup-title">
          <CloudUpload aria-hidden="true" />
          数据备份（云盘或本地）
        </h2>
        <p className="muted">
          备份数据库、附件与脱敏设置。{data?.encrypted ? "已启用加密。" : data?.desktop ? "系统凭据不可用，备份已暂停。" : "当前为明文，请使用受信任的目录。"}
        </p>
      </div>
      {error ? (
        <LoadError retry={() => void mutate()} />
      ) : !data || !config ? (
        <Loading />
      ) : (
        <div className={styles.providerCard}>
          <div className={styles.providerHeader}>
            <span
              className={styles.statusPill}
              data-state={data.available ? "ready" : "warn"}
            >
              {status}
            </span>
            <span className="muted">
              保留最近 {config.maxSnapshots} 份数据库快照
            </span>
          </div>
          {Array.isArray(data.candidateDetails) &&
            data.candidateDetails.length > 0 && (
              <div
                className="flex flex-wrap items-center gap-2"
                role="group"
                aria-label="已检测到的云盘同步目录"
                data-backup-cloud-candidates="true"
              >
                <span className="text-[12px] muted">已检测到可用云盘：</span>
                {data.candidateDetails.map((item) => {
                  const selected = path.trim() === item.path;
                  const providerLabel =
                    item.provider === "local" ? "本机目录" : item.provider;
                  return (
                    <button
                      key={item.path}
                      type="button"
                      className={selected ? "chip-toggle" : "chip-subtle"}
                      title={item.path}
                      aria-pressed={selected}
                      data-backup-candidate-provider={item.provider}
                      disabled={Boolean(pending || running)}
                      onClick={() => setDraft(item.path)}
                    >
                      {selected && <Check size={11} aria-hidden="true" />}
                      <span>{providerLabel} · 可用</span>
                    </button>
                  );
                })}
              </div>
            )}
          <form
            className={styles.backupPath}
            onSubmit={(event) => {
              event.preventDefault();
              void save({ targetDir: path.trim() });
            }}
          >
            <label className={styles.field}>
              备份目标路径
              <input
                className={styles.input}
                value={path}
                onChange={(event) => setDraft(event.target.value)}
                placeholder="输入本机同步目录的绝对路径"
                list={data.candidates.length ? "backup-targets" : undefined}
                disabled={Boolean(pending || running)}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            {data.candidates.length > 0 && (
              <datalist id="backup-targets">
                {data.candidates.map((candidate) => (
                  <option key={candidate} value={candidate} />
                ))}
              </datalist>
            )}
            <button
              className="secondary"
              disabled={!dirty || !path.trim() || Boolean(pending || running)}
            >
              {pending === "path" ? "保存中…" : "保存目录"}
            </button>
          </form>
          <div className={styles.cardActions}>
            {(() => {
              const autoBackupLabel =
                config.intervalHours === 24
                  ? "每日自动备份"
                  : `每 ${config.intervalHours} 小时自动备份`;
              const switchDisabled = !target || Boolean(pending || running);
              return (
                <label
                  className={styles.switchControl}
                  data-disabled={switchDisabled ? "true" : undefined}
                >
                  <button
                    type="button"
                    className="switch"
                    role="switch"
                    aria-label={autoBackupLabel}
                    aria-checked={config.autoEnabled}
                    disabled={switchDisabled}
                    onClick={() =>
                      void save({ autoEnabled: !config.autoEnabled })
                    }
                  />
                  <span>{autoBackupLabel}</span>
                </label>
              );
            })()}
            <button
              type="button"
              className="primary"
              disabled={!data.available || dirty || Boolean(pending || running)}
              onClick={() => void backup()}
            >
              <CloudUpload aria-hidden="true" />
              {running
                ? "备份中…"
                : cloudDrive
                  ? "立即备份到云盘"
                  : "立即备份"}
            </button>
          </div>
          {feedback && (
            <p
              role={feedback.ok ? "status" : "alert"}
              className={styles.testFeedback}
              data-ok={feedback.ok}
            >
              {feedback.message}
            </p>
          )}
          {target && !data.available && (
            <p className="muted">备份目标不可用，请检查同步目录是否已挂载。</p>
          )}
          <div className={styles.backupHistory}>
            {data.desktop && (
              <div className={styles.restoreBox}>
                <h3>从加密快照恢复</h3>
                <p className="muted">
                  使用原系统凭据库中的密钥恢复到新文库，重启后生效。换机前请先安全迁移系统凭据并验证备份。
                </p>
                <div className={styles.restoreRow}>
                  <Select
                    size="lg"
                    wrapperClassName="flex-1 min-w-[220px]"
                    aria-label="恢复快照"
                    value={snapshot}
                    onChange={(e) => setSnapshot(e.target.value)}
                    disabled={Boolean(pending) || running}
                  >
                    <option value="">选择已保存目录中的快照</option>
                    {data.snapshots
                      .filter((item) => item.name.endsWith(".folio"))
                      .map((item) => (
                        <option key={item.name} value={item.name}>
                          {item.name}
                        </option>
                      ))}
                  </Select>
                  <button
                    type="button"
                    className="secondary"
                    onClick={restoreCopy}
                    disabled={
                      Boolean(pending) ||
                      running ||
                      dirty ||
                      !snapshot ||
                      !data.encrypted
                    }
                  >
                    校验并恢复副本
                  </button>
                </div>
              </div>
            )}
            <h3>最近备份记录</h3>
            {config.recentRuns.length === 0 ? (
              <p className="muted">还没有备份记录</p>
            ) : (
              <ul aria-label="最近备份记录">
                {config.recentRuns.map((run, index) => (
                  <li key={`${run.at}-${index}`}>
                    <time dateTime={run.at}>
                      {dateFormat.format(new Date(run.at))}
                    </time>
                    {run.status === "success" ? (
                      <span>
                        {fileSize(run.summary.dbBytes)} · 新增{" "}
                        {run.summary.copiedPdfs} 份 PDF
                      </span>
                    ) : (
                      <span>{run.error}</span>
                    )}
                    <span
                      className={styles.statusPill}
                      data-state={run.status === "success" ? "ready" : "warn"}
                    >
                      {run.status === "success" ? "成功" : "失败"}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
      <LegacyImportCard />
    </section>
  );
}
