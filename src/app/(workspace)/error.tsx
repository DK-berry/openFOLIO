"use client";
import { useT } from "@/i18n/client/use-t";

import Link from "next/link";
import { AlertTriangle, Home, RotateCcw } from "lucide-react";
import styles from "./boundary.module.css";

type WorkspaceErrorProps = {
  error: Error & { digest?: string };
  reset: () => void;
};

export default function WorkspaceError({ reset }: WorkspaceErrorProps) {
  const t = useT("core");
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
        <span className={styles.eyebrow}>{t("workspaceRecovery")}</span>
        <h2 className={styles.title}>{t("pageFailed")}</h2>
        <p className={styles.description}>{t("pageRecovery")}</p>

        <div className={styles.actions}>
          <button
            type="button"
            className={`primary ${styles.actionBtn}`}
            onClick={() => reset()}
          >
            <RotateCcw aria-hidden="true" />
            {t("retryPage")}
          </button>
          <Link href="/triage" className={`secondary ${styles.actionBtn}`}>
            <Home aria-hidden="true" />
            {t("backToReview")}
          </Link>
        </div>
      </div>
    </section>
  );
}
