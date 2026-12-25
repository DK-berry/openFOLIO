"use client";

import { ChevronRight, Download, ShieldCheck, X } from "lucide-react";
import { useDesktopUpdate } from "./update-context";
import styles from "./update.module.css";

export function UpdateBadge() {
  const {
    phase,
    info,
    progress,
    badgeDismissed,
    setSheetOpen,
    dismissBadge,
  } = useDesktopUpdate();

  const visible =
    !badgeDismissed &&
    (phase === "available" ||
      phase === "downloading" ||
      phase === "verifying" ||
      phase === "verified");

  if (!visible) return null;

  const isVerified = phase === "verified";
  const label =
    phase === "downloading"
      ? progress && progress.totalBytes > 0
        ? `更新下载中 ${progress.percent}%`
        : progress && progress.downloadedBytes > 0
          ? `更新下载中 ${(progress.downloadedBytes / (1024 * 1024)).toFixed(1)} MB`
          : "更新下载中…"
      : phase === "verifying"
        ? "正在核验 SHA-256…"
        : isVerified
          ? "更新已就绪 · 安装"
          : `新版本 v${info?.latest ?? ""}`;

  return (
    <div
      className={styles.sidebarCapsule}
      data-verified={isVerified ? "true" : "false"}
      data-update-sidebar-badge="true"
    >
      <button
        type="button"
        className={styles.capsuleMain}
        onClick={() => setSheetOpen(true)}
      >
        {isVerified ? (
          <ShieldCheck size={13} aria-hidden="true" />
        ) : phase === "downloading" || phase === "verifying" ? (
          <Download size={13} aria-hidden="true" />
        ) : (
          <span className={styles.capsuleDot} aria-hidden="true" />
        )}
        <span className={styles.capsuleText}>{label}</span>
        {phase !== "available" && <ChevronRight size={13} aria-hidden="true" />}
      </button>

      {phase === "available" && (
        <button
          type="button"
          className={styles.capsuleDismiss}
          aria-label="收起新版本提示"
          onClick={dismissBadge}
        >
          <X aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
