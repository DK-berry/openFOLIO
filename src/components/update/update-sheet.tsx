"use client";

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

function formatSpeed(bps: number): string {
  if (bps <= 0) return "计算中…";
  if (bps < 1024 ** 2) return `${(bps / 1024).toFixed(0)} KB/s`;
  return `${(bps / 1024 ** 2).toFixed(1)} MB/s`;
}

function formatEta(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "";
  if (sec < 60) return `预计剩余 ${Math.ceil(sec)} 秒`;
  const min = Math.floor(sec / 60);
  const rem = Math.ceil(sec % 60);
  return `预计剩余 ${min} 分 ${rem} 秒`;
}

export function UpdateSheetModal() {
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

  const [lang, setLang] = useState<"zh" | "en">("zh");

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
  const hasKnownTotal = Boolean(progress && progress.totalBytes > 0);
  const safePercent = hasKnownTotal
    ? Math.min(100, Math.max(0, progress!.percent))
    : 0;
  const isUpToDate =
    phase === "up_to_date" ||
    Boolean(info && !info.available && info.current === info.latest);
  const sheetTitle =
    phase === "up_to_date"
      ? "当前已是最新版本"
      : phase === "checking"
        ? "正在检查软件更新…"
        : phase === "installed"
          ? "安装程序已就绪"
          : phase === "error"
            ? info
              ? "更新未能完成"
              : "检查更新失败"
            : "发现 openFOLIO 新版本";
  const downloadTargetName = info?.asset?.name?.trim() ?? "";
  const assetDisplayName = downloadTargetName || verified?.fileName || "";

  return (
    <div
      className={styles.backdrop}
      role="dialog"
      aria-modal="true"
      aria-label="openFOLIO 软件更新"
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
                      ? `当前版本 v${info.current}`
                      : `v${info.current} → v${info.latest}`}
                  </span>
                  {!isUpToDate && info.asset && (
                    <span>
                      {info.asset.name}{info.asset.size ? ` · ${formatBytes(info.asset.size)}` : ""}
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
              aria-label="关闭更新窗口"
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
              <span>正在匿名查询公开正式版元数据…</span>
            </div>
          )}

          {phase === "up_to_date" && info && (
            <div className={styles.progressCard} role="status">
              <span className={styles.verifiedBadge}>
                <CheckCircle2 aria-hidden="true" />
                当前已是最新正式版（v{info.current}）
              </span>
              <p className={styles.honestNote}>
                openFOLIO 不会静默上传设备指纹，仅在你主动检查更新时匿名读取公开版本信息。
              </p>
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
                <span>已通过官方直连通道核验版本</span>
              </div>
              <p className={styles.honestNote}>
                {info?.fallbackReason === "rate_limited"
                  ? "当前网络出口触发 GitHub API 匿名限流，已自动切换官方发布页直连校验；安装包下载后仍严格执行 SHA-256 完整性校验。"
                  : "已通过官方发布页直连通道核验版本与摘要清单；安装包下载后仍严格执行 SHA-256 完整性校验。"}
              </p>
              {!notesText && info?.releaseUrl && (
                <a
                  href={info.releaseUrl}
                  target="_blank"
                  rel="noreferrer"
                  className={styles.fallbackReleaseLink}
                  data-update-release-link="true"
                >
                  前往 GitHub 官方发布页查看完整更新说明
                  <ArrowUpRight size={13} aria-hidden="true" />
                </a>
              )}
            </div>
          )}

          {notesText && phase !== "up_to_date" && (
            <section aria-label="更新亮点">
              <div className={styles.notesHead}>
                <span className={styles.notesTitle}>本次更新亮点</span>
                {hasBothNotes && (
                  <div className="tabs" role="group" aria-label="更新说明语言">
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
                    ? "下载完成，正在独立核验 SHA-256 摘要…"
                    : downloadTargetName
                      ? `正在下载 ${downloadTargetName}`
                      : "正在下载安装包"}
                </span>
                <span className={styles.progressPct} data-update-progress-pct="true">
                  {phase === "verifying"
                    ? "100%"
                    : hasKnownTotal
                      ? `${safePercent}%`
                      : "下载中"}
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
                      已下载 {formatBytes(progress.downloadedBytes)} /{" "}
                      {formatBytes(progress.totalBytes)} ·{" "}
                      {formatSpeed(progress.speedBps)}
                      {progress.etaSec > 0
                        ? ` · ${formatEta(progress.etaSec)}`
                        : ""}
                    </>
                  ) : (
                    <>
                      已下载 {formatBytes(progress.downloadedBytes)} ·{" "}
                      {formatSpeed(progress.speedBps)}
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
                  SHA-256 校验通过
                </span>
                <details className={styles.digestDetails}>
                  <summary>
                    查看完整性摘要（{verified.sha256.slice(0, 12)}…）
                  </summary>
                  <div className={styles.digestMono}>
                    {verified.fileName}
                    {"\n"}SHA-256: {verified.sha256}
                  </div>
                </details>
                <p className={styles.honestNote}>
                  {installMessage ||
                    (info?.channel === "signed"
                      ? "安装包已通过签名与 SHA-256 双重校验，点击下方按钮将自动完成更新并重启；本地文献库与钥匙串数据完整保留。"
                      : "安装包已通过 SHA-256 完整性校验。点击下方按钮将为你打开安装包，按系统引导完成覆盖即可；你的本地文献库与钥匙串凭据将完整保留。")}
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
              忽略此版本
            </button>
          )}
          {isBusyDownload && (
            <button
              type="button"
              className="secondary"
              onClick={() => setSheetOpen(false)}
            >
              后台收起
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
                  稍后再说
                </button>
                <button
                  type="button"
                  className="primary"
                  data-update-start-btn="true"
                  onClick={() => void startDownload()}
                >
                  <Download size={14} aria-hidden="true" />
                  立即更新
                </button>
              </>
            )}

            {isBusyDownload && (
              <button
                type="button"
                className="secondary"
                data-update-cancel-btn="true"
                onClick={() => void cancelDownload()}
              >
                取消下载
              </button>
            )}

            {phase === "verified" && (
              <>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => setSheetOpen(false)}
                >
                  稍后安装
                </button>
                <button
                  type="button"
                  className="primary"
                  data-update-install-btn="true"
                  onClick={() => void triggerInstall()}
                >
                  <ShieldCheck size={14} aria-hidden="true" />
                  {info?.channel === "signed"
                    ? "重启并完成更新"
                    : "打开安装程序"}
                </button>
              </>
            )}

            {phase === "installing" && (
              <button type="button" className="primary" disabled>
                <LoaderCircle size={14} className="animate-spin" />
                正在安全保存文库并启动安装…
              </button>
            )}

            {phase === "error" && (
              <>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => setSheetOpen(false)}
                >
                  关闭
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
                  重试
                </button>
              </>
            )}

            {(phase === "up_to_date" || phase === "installed") && (
              <button
                type="button"
                className="primary"
                onClick={() => setSheetOpen(false)}
              >
                好的
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}
