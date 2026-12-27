"use client";

import Link from "next/link";
import { AlertTriangle, Home, RotateCcw } from "lucide-react";
import styles from "./boundary.module.css";

type WorkspaceErrorProps = {
  error: Error & { digest?: string };
  reset: () => void;
};

export default function WorkspaceError({ reset }: WorkspaceErrorProps) {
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
      </div>
    </section>
  );
}
