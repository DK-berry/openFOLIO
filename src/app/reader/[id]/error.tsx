"use client";

import Link from "next/link";
import { useEffect } from "react";
import { AlertTriangle, BookOpen, ChevronDown, RotateCcw } from "lucide-react";
import styles from "../../(workspace)/boundary.module.css";

type ReaderErrorProps = {
  error: Error & { digest?: string };
  reset: () => void;
};

function readErrorDetails(error: unknown): {
  message: string | null;
  digest: string | null;
} {
  if (error instanceof Error) {
    const digest =
      "digest" in error &&
      typeof error.digest === "string" &&
      error.digest.trim()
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

export default function ReaderError({ error, reset }: ReaderErrorProps) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  const { message, digest } = readErrorDetails(error);

  return (
    <main
      className={styles.fullPageStage}
      role="alert"
      aria-live="polite"
      data-reader-error="true"
    >
      <div className={styles.card}>
        <div className={styles.iconBadge} data-tone="danger" aria-hidden="true">
          <AlertTriangle />
        </div>
        <span className={styles.eyebrow}>精读恢复</span>
        <h1 className={styles.title}>阅读器遇到意外中断</h1>
        <p className={styles.description}>
          已保存的论文 PDF、高亮标注与阅读笔记均未受影响。你可以直接重新加载本篇论文，或返回「我的文献」。
        </p>

        <div className={styles.actions}>
          <button
            type="button"
            className={`primary ${styles.actionBtn}`}
            onClick={() => reset()}
          >
            <RotateCcw aria-hidden="true" />
            重新加载阅读器
          </button>
          <Link href="/library" className={`secondary ${styles.actionBtn}`}>
            <BookOpen aria-hidden="true" />
            返回我的文献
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
    </main>
  );
}
