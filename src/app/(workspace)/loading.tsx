"use client";
import { useT } from "@/i18n/client/use-t";
import styles from "./boundary.module.css";

export default function WorkspaceLoading() {
  const t = useT("core");
  return (
    <section
      className={styles.loadingStage}
      role="status"
      aria-busy="true"
      aria-label={t("workspaceLoading")}
      data-workspace-loading="true"
    >
      <div className={styles.loadingColumn} aria-hidden="true">
        <div className={styles.skeletonCard}>
          <div className={styles.skeletonMetaRow}>
            <span
              className={`${styles.skeletonBar} ${styles.skeletonPill}`}
              style={{ width: "92px" }}
            />
            <span
              className={`${styles.skeletonBar} ${styles.skeletonPill}`}
              style={{ width: "64px" }}
            />
            <span
              className={`${styles.skeletonBar} ${styles.skeletonPill}`}
              style={{ width: "78px", marginLeft: "auto" }}
            />
          </div>

          <div className={styles.skeletonGroup}>
            <span
              className={`${styles.skeletonBar} ${styles.skeletonHeading}`}
              style={{ width: "86%" }}
            />
            <span
              className={`${styles.skeletonBar} ${styles.skeletonHeading}`}
              style={{ width: "58%" }}
            />
          </div>

          <div className={styles.skeletonBlock} />

          <div className={styles.skeletonGroup}>
            <span className={styles.skeletonBar} style={{ width: "94%" }} />
            <span className={styles.skeletonBar} style={{ width: "76%" }} />
          </div>
        </div>

        <div
          className={`${styles.skeletonCard} ${styles.skeletonCardSecondary}`}
        >
          <div className={styles.skeletonMetaRow}>
            <span
              className={`${styles.skeletonBar} ${styles.skeletonPill}`}
              style={{ width: "80px" }}
            />
            <span
              className={`${styles.skeletonBar} ${styles.skeletonPill}`}
              style={{ width: "110px" }}
            />
          </div>
          <span
            className={`${styles.skeletonBar} ${styles.skeletonHeading}`}
            style={{ width: "72%" }}
          />
          <span className={styles.skeletonBar} style={{ width: "88%" }} />
        </div>
      </div>
    </section>
  );
}
