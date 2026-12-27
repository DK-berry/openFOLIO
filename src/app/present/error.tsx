"use client";
import { useT } from "@/i18n/client/use-t";

import Link from "next/link";
import { AlertTriangle, Home, RotateCcw } from "lucide-react";
import styles from "../(workspace)/boundary.module.css";

type PresentErrorProps = {
  error: Error & { digest?: string };
  reset: () => void;
};

export default function PresentError({ reset }: PresentErrorProps) {
  const t = useT("core");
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
        <span className={styles.eyebrow}>{t("presentRecovery")}</span>
        <h1 className={styles.title}>{t("presentFailed")}</h1>
        <p className={styles.description}>{t("presentHelp")}</p>

        <div className={styles.actions}>
          <button
            type="button"
            className={`primary ${styles.actionBtn}`}
            onClick={() => reset()}
          >
            <RotateCcw aria-hidden="true" />
            {t("retryPresent")}
          </button>
          <Link href="/triage" className={`secondary ${styles.actionBtn}`}>
            <Home aria-hidden="true" />
            {t("backWorkspace")}
          </Link>
        </div>
      </div>
    </main>
  );
}
