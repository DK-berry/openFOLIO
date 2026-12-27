"use client";

import Link from "next/link";
import { AlertTriangle, Home, RotateCcw } from "lucide-react";
import styles from "../(workspace)/boundary.module.css";

type PresentErrorProps = {
  error: Error & { digest?: string };
  reset: () => void;
};

export default function PresentError({ reset }: PresentErrorProps) {
  return (
    <main
      className={styles.fullPageStage}
      role="alert"
      aria-live="polite"
      data-present-error="true"
    >
      <div className={styles.card}>
        <div className={styles.iconBadge} data-tone="danger" aria-hidden="true">
          <AlertTriangle />
        </div>
        <span className={styles.eyebrow}>openFOLIO · 演示恢复</span>
        <h1 className={styles.title}>演示界面遇到意外中断</h1>
        <p className={styles.description}>
          你可以重试当前演示。返回工作台前，请先停止屏幕共享。
        </p>

        <div className={styles.actions}>
          <button
            type="button"
            className={`primary ${styles.actionBtn}`}
            onClick={() => reset()}
          >
            <RotateCcw aria-hidden="true" />
            重试演示
          </button>
          <Link href="/triage" className={`secondary ${styles.actionBtn}`}>
            <Home aria-hidden="true" />
            退回工作台
          </Link>
        </div>
      </div>
    </main>
  );
}
