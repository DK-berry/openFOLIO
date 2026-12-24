"use client";

import Link from "next/link";
import { useEffect } from "react";
import { AlertTriangle, ChevronDown, Home, RotateCcw } from "lucide-react";
import styles from "./boundary.module.css";

type WorkspaceErrorProps = {
  error: Error & { digest?: string };
  reset: () => void;
};

function readErrorDetails(error: unknown): {
  message: string | null;
  digest: string | null;
} {
  if (error instanceof Error) {
    const digest =
      "digest" in error && typeof error.digest === "string" && error.digest.trim()
        ? error.digest.trim()
        : null;
    const message = error.message.trim() || null;
    return { message, digest };
  }
  if (typeof error === "string" && error.trim()) {
    return { message: error.trim(), digest: null };
  }
  return { message: null, digest: null };
}

export default function WorkspaceError({ error, reset }: WorkspaceErrorProps) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  const { message, digest } = readErrorDetails(error);

  return (
    <section
      className={styles.workspaceStage}
      role="alert"
      aria-live="polite"
      data-workspace-error="true"
    >
      <div className={styles.card}>
        <div className={styles.iconBadge} data-tone="danger" aria-hidden="true">
          <AlertTriangle />
        </div>
        <span className={styles.eyebrow}>openFOLIO · 工作区恢复</span>
        <h2 className={styles.title}>当前页面遇到意外中断</h2>
        <p className={styles.description}>
          已保存的论文、笔记与配置均未受影响。你可以直接重试当前页，或返回待审阅继续浏览。
        </p>

        <div className={styles.actions}>
          <button
            type="button"
            className={`primary ${styles.actionBtn}`}
            onClick={() => reset()}
          >
            <RotateCcw aria-hidden="true" />
            重试当前页
          </button>
          <Link href="/triage" className={`secondary ${styles.actionBtn}`}>
            <Home aria-hidden="true" />
            返回待审阅
          </Link>
        </div>

        <details className={styles.details}>
          <summary className={styles.detailsSummary}>
            <ChevronDown aria-hidden="true" />
            查看技术详情
          </summary>
          <div className={styles.detailsBody}>
            <p className={styles.detailsRow}>
              <span className={styles.detailsLabel}>错误信息：</span>
              {message ?? "未提供额外错误信息"}
            </p>
            {digest && (
              <p className={styles.detailsRow}>
                <span className={styles.detailsLabel}>错误标识：</span>
                {digest}
              </p>
            )}
          </div>
        </details>
      </div>
    </section>
  );
}
