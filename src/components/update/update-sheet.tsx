"use client";
import { LazyScope } from "@/i18n/client/lazy-scope";
import { useLocale } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";

import { useEffect, useState } from "react";
import {
  ArrowUpRight,
  CheckCircle2,
  CircleAlert,
  Download,
  LoaderCircle,
  RefreshCw,
  ShieldCheck,
  X,
} from "lucide-react";
import { OpenFolioMark } from "../brand/openfolio-mark";
import { MarkdownTableView } from "../steward/markdown-table";
import { useDesktopUpdate } from "./update-context";
import styles from "./update.module.css";

function formatBytes(bytes: number): string {
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

export function UpdateSheetModal() {
  return (
    <LazyScope ns="update">
      <UpdateSheetModalBody />
    </LazyScope>
  );
}

function UpdateSheetModalBody() {
  const t = useT("update");
  function formatSpeed(bps: number): string {
    if (bps <= 0) return t("calculating");
    if (bps < 1024 ** 2) return `${(bps / 1024).toFixed(0)} KB/s`;
    return `${(bps / 1024 ** 2).toFixed(1)} MB/s`;
  }

  function formatEta(sec: number): string {
    if (!Number.isFinite(sec) || sec <= 0) return "";
    if (sec < 60) return t("seconds", { seconds: Math.ceil(sec) });
    const min = Math.floor(sec / 60);
    const rem = Math.ceil(sec % 60);
    return t("minutes", { minutes: min, seconds: rem });
  }

  const {
    phase,
    info,
    progress,
    verified,
    errorMessage,
    installMessage,
    sheetOpen,
    setSheetOpen,
    ignoreVersion,
    checkUpdate,
    startDownload,
    cancelDownload,
    triggerInstall,
  } = useDesktopUpdate();

  const { locale } = useLocale();
  const [chosen, setLang] = useState<"zh" | "en">();
  const lang = chosen ?? (locale === "en-US" ? "en" : "zh");

  useEffect(() => {
    if (!sheetOpen) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && phase !== "installing") {
        event.stopImmediatePropagation();
        setSheetOpen(false);
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [phase, setSheetOpen, sheetOpen]);

  if (!sheetOpen) return null;

  const zhTrim = info?.notesZh?.trim() ?? "";
  const enTrim = info?.notesEn?.trim() ?? "";
  const hasBothNotes = Boolean(zhTrim && enTrim && zhTrim !== enTrim);
  const notesText = lang === "zh" ? zhTrim || enTrim : enTrim || zhTrim;

  const isBusyDownload = phase === "downloading" || phase === "verifying";
  const isDirectFallback = info?.metadataSource === "direct_fallback";
  const isNextGeneration = Boolean(info?.nextGeneration);
  const nextGenerationUrl =
    info?.releaseUrl ?? "https://github.com/DK-berry/openFOLIO/releases/latest";
  const hasKnownTotal = Boolean(progress && progress.totalBytes > 0);
  const safePercent = hasKnownTotal
    ? Math.min(100, Math.max(0, progress!.percent))
    : 0;
  const isUpToDate =
    phase === "up_to_date" ||
    Boolean(info && !info.available && info.current === info.latest);
  const sheetTitle =
    phase === "up_to_date"
      ? t("current")
      : phase === "checking"
        ? t("checking")
        : phase === "installed"
          ? t("ready")
          : phase === "error"
            ? info
              ? t("incomplete")
              : t("failed")
            : isNextGeneration
              ? t("nextGenerationTitle")
              : t("available");
  const downloadTargetName = info?.asset?.name?.trim() ?? "";
  const assetDisplayName = downloadTargetName || verified?.fileName || "";

  return (
    <div
      className={styles.backdrop}
      role="dialog"
      aria-modal="true"
      aria-label={t("title")}
      data-update-sheet="true"
      data-update-phase={phase}
      onClick={(event) => {
        if (event.target === event.currentTarget && phase !== "installing") {
          setSheetOpen(false);
        }
      }}
    >
      <div className={styles.sheet}>
        <header className={styles.header}>
          <div className={styles.headerIdentity}>
            <OpenFolioMark size={34} />
            <div className={styles.headerText}>
              <h2 className={styles.headerTitle}>{sheetTitle}</h2>
              {info && (
                <div className={styles.versionRow}>
                  <span className={styles.versionPill}>
                    {isUpToDate
                      ? t("version", { version: info.current })
                      : `v${info.current} → v${info.latest}`}
                  </span>
                  {!isUpToDate && info.asset && (
                    <span>
                      {info.asset.name}
                      {info.asset.size
                        ? ` · ${formatBytes(info.asset.size)}`
                        : ""}
                    </span>
                  )}
                  {!isUpToDate && !info.asset && assetDisplayName && (
                    <span>{assetDisplayName}</span>
                  )}
                </div>
              )}
            </div>
          </div>

          {phase !== "installing" && (
            <button
              type="button"
              className="icon"
              aria-label={t("closeWindow")}
              onClick={() => setSheetOpen(false)}
            >
              <X aria-hidden="true" />
            </button>
          )}
        </header>

        <div className={styles.body}>
          {phase === "checking" && (
            <div className="flex items-center gap-2 py-4 muted" role="status">
              <LoaderCircle size={16} className="animate-spin" />
              <span>{t("query")}</span>
            </div>
          )}

          {phase === "up_to_date" && info && (
            <div className={styles.progressCard} role="status">
              <span className={styles.verifiedBadge}>
                <CheckCircle2 aria-hidden="true" />
                {t("latest", { version: info.current })}
              </span>
              <p className={styles.honestNote}>{t("privacy")}</p>
            </div>
          )}

          {isNextGeneration && info && phase !== "up_to_date" && (
            <div
              className={styles.nextGenCard}
              role="status"
              data-update-next-generation="true"
            >
              <div className={styles.nextGenHead}>
                <ShieldCheck size={14} aria-hidden="true" />
                <span>{t("nextGenerationTitle")}</span>
              </div>
              <p className={styles.nextGenBody}>
                {t("nextGenerationBody", { version: info.latest })}
              </p>
              <a
                href={nextGenerationUrl}
                target="_blank"
                rel="noreferrer"
                className={styles.fallbackReleaseLink}
                data-update-next-gen-link="true"
              >
                {t("nextGenerationDownloadBtn")}
                <ArrowUpRight size={13} aria-hidden="true" />
              </a>
            </div>
          )}

          {isDirectFallback && phase !== "up_to_date" && (
            <div
              className={styles.fallbackCard}
              role="status"
              data-update-fallback-banner="true"
            >
              <div className={styles.fallbackHead}>
                <ShieldCheck size={14} aria-hidden="true" />
                <span>{t("verified")}</span>
              </div>
              <p className={styles.honestNote}>
                {info?.fallbackReason === "rate_limited"
                  ? t("limit")
                  : t("fallback")}
              </p>
              {!notesText && info?.releaseUrl && (
                <a
                  href={info.releaseUrl}
                  target="_blank"
                  rel="noreferrer"
                  className={styles.fallbackReleaseLink}
                  data-update-release-link="true"
                >
                  {t("github")}
                  <ArrowUpRight size={13} aria-hidden="true" />
                </a>
              )}
            </div>
          )}

          {notesText && phase !== "up_to_date" && (
            <section aria-label={t("highlights")}>
              <div className={styles.notesHead}>
                <span className={styles.notesTitle}>{t("changes")}</span>
                {hasBothNotes && (
                  <div className="tabs" role="group" aria-label={t("language")}>
                    <button
                      type="button"
                      aria-pressed={lang === "zh"}
                      data-update-notes-lang="zh"
                      onClick={() => setLang("zh")}
                    >
                      中文
                    </button>
                    <button
                      type="button"
                      aria-pressed={lang === "en"}
                      data-update-notes-lang="en"
                      onClick={() => setLang("en")}
                    >
                      English
                    </button>
                  </div>
                )}
              </div>
              <div className={styles.notesBox} data-update-notes="true">
                <MarkdownTableView content={notesText} compact={true} />
              </div>
            </section>
          )}

          {isBusyDownload && (
            <div
              className={styles.progressCard}
              role="status"
              aria-live="polite"
              data-update-download-progress="true"
            >
              <div className={styles.progressTop}>
                <span>
                  {phase === "verifying"
                    ? t("checkingHash")
                    : downloadTargetName
                      ? t("downloading", { file: downloadTargetName })
                      : t("download")}
                </span>
                <span
                  className={styles.progressPct}
                  data-update-progress-pct="true"
                >
                  {phase === "verifying"
                    ? "100%"
                    : hasKnownTotal
                      ? `${safePercent}%`
                      : t("progress")}
                </span>
              </div>
              <div className={styles.track}>
                {phase === "downloading" && !hasKnownTotal ? (
                  <div
                    className={`${styles.fill} ${styles.fillIndeterminate}`}
                    data-update-indeterminate="true"
                  />
                ) : (
                  <div
                    className={styles.fill}
                    style={{
                      width: `${phase === "verifying" ? 100 : safePercent}%`,
                    }}
                  />
                )}
              </div>
              {progress && phase === "downloading" && (
                <div className={styles.metricsLine} data-update-metrics="true">
                  {hasKnownTotal ? (
                    <>
                      {t("downloaded")} {formatBytes(progress.downloadedBytes)}{" "}
                      / {formatBytes(progress.totalBytes)} ·{" "}
                      {formatSpeed(progress.speedBps)}
                      {progress.etaSec > 0
                        ? ` · ${formatEta(progress.etaSec)}`
                        : ""}
                    </>
                  ) : (
                    <>
                      {t("downloaded")} {formatBytes(progress.downloadedBytes)}{" "}
                      · {formatSpeed(progress.speedBps)}
                    </>
                  )}
                </div>
              )}
            </div>
          )}

          {(phase === "verified" ||
            phase === "installing" ||
            phase === "installed") &&
            verified && (
              <div
                className={styles.progressCard}
                role="status"
                data-update-verified-card="true"
              >
                <div className={styles.track}>
                  <div
                    className={`${styles.fill} ${styles.fillVerified}`}
                    style={{ width: "100%" }}
                  />
                </div>
                <span
                  className={styles.verifiedBadge}
                  data-update-sha256-verified="true"
                >
                  <ShieldCheck aria-hidden="true" />
                  {t("valid")}
                </span>
                <details className={styles.digestDetails}>
                  <summary>
                    {t("showHash", { hash: verified.sha256.slice(0, 12) })}
                  </summary>
                  <div className={styles.digestMono}>
                    {verified.fileName}
                    {"\n"}SHA-256: {verified.sha256}
                  </div>
                </details>
                <p className={styles.honestNote}>
                  {installMessage ||
                    (info?.channel === "signed"
                      ? t("restartHint")
                      : t("installerHint"))}
                </p>
              </div>
            )}

          {phase === "error" && errorMessage && (
            <div
              className={styles.errorBox}
              role="alert"
              data-update-error="true"
            >
              <CircleAlert aria-hidden="true" />
              <span>{errorMessage}</span>
            </div>
          )}
        </div>

        <footer className={styles.footer}>
          {phase === "available" && info && (
            <button
              type="button"
              className={styles.ignoreBtn}
              onClick={() => ignoreVersion(info.latest)}
            >
              {t("ignore")}
            </button>
          )}
          {isBusyDownload && (
            <button
              type="button"
              className="secondary"
              onClick={() => setSheetOpen(false)}
            >
              {t("hide")}
            </button>
          )}

          <div className={styles.footerActions}>
            {phase === "available" && (
              <>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => setSheetOpen(false)}
                >
                  {t("later")}
                </button>
                {isNextGeneration ? (
                  <a
                    href={nextGenerationUrl}
                    target="_blank"
                    rel="noreferrer"
                    className={`primary ${styles.releaseActionLink}`}
                    data-update-next-gen-cta="true"
                  >
                    <Download size={14} aria-hidden="true" />
                    {t("nextGenerationDownloadBtn")}
                    <ArrowUpRight size={13} aria-hidden="true" />
                  </a>
                ) : (
                  <button
                    type="button"
                    className="primary"
                    data-update-start-btn="true"
                    onClick={() => void startDownload()}
                  >
                    <Download size={14} aria-hidden="true" />
                    {t("update")}
                  </button>
                )}
              </>
            )}

            {isBusyDownload && (
              <button
                type="button"
                className="secondary"
                data-update-cancel-btn="true"
                onClick={() => void cancelDownload()}
              >
                {t("cancel")}
              </button>
            )}

            {phase === "verified" && (
              <>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => setSheetOpen(false)}
                >
                  {t("defer")}
                </button>
                <button
                  type="button"
                  className="primary"
                  data-update-install-btn="true"
                  onClick={() => void triggerInstall()}
                >
                  <ShieldCheck size={14} aria-hidden="true" />
                  {info?.channel === "signed" ? t("restart") : t("open")}
                </button>
              </>
            )}

            {phase === "installing" && (
              <button type="button" className="primary" disabled>
                <LoaderCircle size={14} className="animate-spin" />
                {t("installing")}
              </button>
            )}

            {phase === "error" && (
              <>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => setSheetOpen(false)}
                >
                  {t("close")}
                </button>
                <button
                  type="button"
                  className="primary"
                  data-update-retry-btn="true"
                  onClick={() =>
                    void (info?.runId ? startDownload() : checkUpdate(true))
                  }
                >
                  <RefreshCw size={14} aria-hidden="true" />
                  {t("retry")}
                </button>
              </>
            )}

            {(phase === "up_to_date" || phase === "installed") && (
              <button
                type="button"
                className="primary"
                onClick={() => setSheetOpen(false)}
              >
                {t("ok")}
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}
