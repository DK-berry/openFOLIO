"use client";

import { useRef, useState } from "react";
import { Check, CloudUpload } from "lucide-react";
import useSWR from "swr";
import { z } from "zod";
import { useFormat } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
import { request } from "@/components/api";
import { LoadError, Loading } from "@/components/ui/feedback";
import { Select } from "@/components/ui/select";
import type { BackupStatus, BackupSummary } from "@/server/backup";
import { LegacyImportCard } from "./legacy-import-card";
import styles from "./settings-cards.module.css";

const endpoint = "/api/backup";
const statusSchema = z.custom<BackupStatus>();
const summarySchema = z.custom<BackupSummary>();

function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

export function BackupCard() {
  const t = useT("settings");
  const fmt = useFormat();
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
      ? t("backupStatusCloudReady")
      : target && !cloudDrive
        ? t("backupStatusCustomDir")
        : t("backupStatusNoCloud");
  const running = pending === "backup" || data?.running;

  async function restoreCopy() {
    if (
      busyRef.current ||
      !snapshot ||
      !window.confirm(t("restoreConfirmPrompt"))
    )
      return;
    busyRef.current = true;
    setPending("restore");
    try {
      const restored = await request(
        endpoint,
        z.object({ library: z.string() }),
        "PUT",
        { snapshot, confirm: true },
      );
      setFeedback({
        ok: true,
        message: t("restoreSuccessFeedback", { library: restored.library }),
      });
    } catch (err) {
      setFeedback({
        ok: false,
        message: err instanceof Error ? err.message : t("restoreFailedFeedback"),
      });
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
        setFeedback({ ok: true, message: t("backupDirSavedFeedback") });
      }
    } catch (err) {
      setFeedback({
        ok: false,
        message:
          err instanceof Error ? err.message : t("backupSaveFailedFeedback"),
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
        message: t("backupSuccessFeedback", {
          dbSize: fileSize(result.dbBytes),
          copied: result.copiedPdfs,
          skipped: result.skippedPdfs,
        }),
      });
    } catch (err) {
      setFeedback({
        ok: false,
        message: err instanceof Error ? err.message : t("backupFailedFeedback"),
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
          {t("backupTitle")}
        </h2>
        <p className="muted">
          {t("backupDescBase")}
          {data?.encrypted
            ? t("backupDescEncrypted")
            : data?.desktop
              ? t("backupDescKeychainUnavailable")
              : t("backupDescPlaintext")}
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
              {t("backupKeepSnapshots", { count: config.maxSnapshots })}
            </span>
          </div>
          {Array.isArray(data.candidateDetails) &&
            data.candidateDetails.length > 0 && (
              <div
                className="flex flex-wrap items-center gap-2"
                role="group"
                aria-label={t("backupCandidatesAria")}
                data-backup-cloud-candidates="true"
              >
                <span className="text-[12px] muted">
                  {t("backupDetectedCloudsLabel")}
                </span>
                {data.candidateDetails.map((item) => {
                  const selected = path.trim() === item.path;
                  const providerLabel =
                    item.provider === "local"
                      ? t("backupLocalDir")
                      : item.provider;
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
                      <span>
                        {t("backupCandidateAvailable", {
                          provider: providerLabel,
                        })}
                      </span>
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
              {t("backupTargetDirLabel")}
              <input
                className={styles.input}
                value={path}
                onChange={(event) => setDraft(event.target.value)}
                placeholder={t("backupTargetDirPlaceholder")}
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
              {pending === "path" ? t("saving") : t("saveDirBtn")}
            </button>
          </form>
          <div className={styles.cardActions}>
            {(() => {
              const autoBackupLabel =
                config.intervalHours === 24
                  ? t("autoBackupDaily")
                  : t("autoBackupInterval", { hours: config.intervalHours });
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
                ? t("backingUpBtn")
                : cloudDrive
                  ? t("backupToCloudBtn")
                  : t("backupNowBtn")}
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
            <p className="muted">{t("backupUnavailableNote")}</p>
          )}
          <div className={styles.backupHistory}>
            {data.desktop && (
              <div className={styles.restoreBox}>
                <h3>{t("restoreBoxTitle")}</h3>
                <p className="muted">{t("restoreBoxDesc")}</p>
                <div className={styles.restoreRow}>
                  <Select
                    size="lg"
                    wrapperClassName="flex-1 min-w-[220px]"
                    aria-label={t("restoreSnapshotAria")}
                    value={snapshot}
                    onChange={(e) => setSnapshot(e.target.value)}
                    disabled={Boolean(pending) || running}
                  >
                    <option value="">{t("restoreSelectPlaceholder")}</option>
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
                    {t("restoreVerifyBtn")}
                  </button>
                </div>
              </div>
            )}
            <h3>{t("recentBackupsTitle")}</h3>
            {config.recentRuns.length === 0 ? (
              <p className="muted">{t("recentBackupsEmpty")}</p>
            ) : (
              <ul aria-label={t("recentBackupsTitle")}>
                {config.recentRuns.map((run, index) => (
                  <li key={`${run.at}-${index}`}>
                    <time dateTime={run.at}>
                      {fmt.date(run.at, {
                        dateStyle: "medium",
                        timeStyle: "short",
                      })}
                    </time>
                    {run.status === "success" ? (
                      <span>
                        {t("backupRunSummary", {
                          dbSize: fileSize(run.summary.dbBytes),
                          copied: run.summary.copiedPdfs,
                        })}
                      </span>
                    ) : (
                      <span>{run.error}</span>
                    )}
                    <span
                      className={styles.statusPill}
                      data-state={run.status === "success" ? "ready" : "warn"}
                    >
                      {run.status === "success"
                        ? t("backupRunSuccess")
                        : t("backupRunFailed")}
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
