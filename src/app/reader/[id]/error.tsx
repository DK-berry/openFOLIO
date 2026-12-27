"use client";

import Link from "next/link";
import { AlertTriangle, BookOpen, RotateCcw } from "lucide-react";
import { useLocale } from "@/i18n/client/provider";
import styles from "../../(workspace)/boundary.module.css";

type ReaderErrorProps = {
  error: Error & { digest?: string };
  reset: () => void;
};

const COPY = {
  "zh-CN": {
    eyebrow: "精读恢复",
    title: "阅读器遇到意外中断",
    description:
      "已保存的论文 PDF、高亮标注与阅读笔记均未受影响。你可以直接重新加载本篇论文，或返回「我的文献」。",
    reload: "重新加载阅读器",
    back: "返回我的文献",
  },
  "en-US": {
    eyebrow: "Reader recovery",
    title: "The reader stopped responding",
    description:
      "Your saved PDF, highlights, and reading notes are safe. Reload this paper or return to My Library.",
    reload: "Reload reader",
    back: "Back to My Library",
  },
} as const;

export default function ReaderError({ reset }: ReaderErrorProps) {
  const { locale } = useLocale();
  const copy = COPY[locale];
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
        <span className={styles.eyebrow}>{copy.eyebrow}</span>
        <h1 className={styles.title}>{copy.title}</h1>
        <p className={styles.description}>{copy.description}</p>

        <div className={styles.actions}>
          <button
            type="button"
            className={`primary ${styles.actionBtn}`}
            onClick={() => reset()}
          >
            <RotateCcw aria-hidden="true" />
            {copy.reload}
          </button>
          <Link href="/library" className={`secondary ${styles.actionBtn}`}>
            <BookOpen aria-hidden="true" />
            {copy.back}
          </Link>
        </div>
      </div>
    </main>
  );
}
