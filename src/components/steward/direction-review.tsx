"use client";

import { formatFor } from "@/i18n/core/format";
import { useLocale } from "@/i18n/client/provider";
import { useStewardT } from "./messages";
import { useEffect, useState } from "react";
import { ArrowRight, ListChecks, Undo2 } from "lucide-react";
import { directionReview, type DirectionReview } from "@/shared/steward-directions";
import type { StewardClient } from "./session";
import styles from "./direction-review.module.css";

// Interaction references only. No third-party code or assets are included.
// Check individual entries (BSD-3-Clause) https://github.com/OpenRefine/OpenRefine/blob/master/main/webapp/modules/core/scripts/dialogs/clustering-dialog.js#L490-L505
// https://github.com/OpenRefine/OpenRefine/blob/master/LICENSE.txt
// Review and undo (MIT) https://github.com/microsoft/vscode/blob/main/src/vs/workbench/contrib/chat/browser/chatEditing/chatEditingTextModelChangeService.ts#L395-L425
// https://github.com/microsoft/vscode/blob/main/LICENSE.txt
type Row = DirectionReview["rows"][number];
function Change({ row }: { row: Row }) {
  const t = useStewardT();
  const format = formatFor(useLocale().locale);
  const source = { explicit: t("explicit"), keywords: t("keywords"), linked: t("linked") };
  const reason = {
    identity: t("identity"),
    field: t("field"),
    proposal: t("proposal"),
    missing: t("missing"),
  };
  const outcome = {
    pending: "",
    unselected: t("unselected"),
    applied: t("applied"),
    skipped: t("skipped"),
    undone: t("undone"),
    preserved: t("preserved"),
  };

  return (
    <span className={styles.change}>
      <strong>{row.title}</strong>
      <span className={styles.diff}>
        <span>{format.list(row.from) || t("unclassified")}</span>
        <ArrowRight aria-label={t("changeTo")} size={13} />
        <span>{format.list(row.to) || t("unclassified")}</span>
      </span>
      <small data-conflict={Boolean(row.conflict)}>
        {row.status === "pending" ? source[row.source] : outcome[row.status]}
        {row.conflict && " · " + reason[row.conflict]}
      </small>
    </span>
  );
}

export function DirectionPicker({
  review,
  expiresAt,
  busy,
  decide,
}: {
  review: DirectionReview;
  expiresAt: string;
  busy: boolean;
  decide: (decision: "approve" | "deny", selectedIds?: string[]) => void;
}) {
  const t = useStewardT();
  const [chosen, setChosen] = useState<string[]>([]);
  const [seconds, setSeconds] = useState<number>();
  useEffect(() => {
    const tick = () =>
      setSeconds(Math.max(0, Math.ceil((Date.parse(expiresAt) - Date.now()) / 1000)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [expiresAt]);
  const all = chosen.length === review.rows.length;
  return (
    <section
      role="alertdialog"
      aria-label={t("reviewTopics")}
      className={styles.picker}
      data-steward-grant-card="true"
    >
      <div className={styles.head}>
        <ListChecks size={16} aria-hidden="true" />
        <strong>{t("reviewTopics")}</strong>
        <span>{seconds === 0 ? t("expired") : seconds != null && t("confirmWithin", { value: seconds })}</span>
      </div>
      <div className={styles.tools}>
        <span aria-live="polite">
          {t("selected")} {chosen.length} / {review.rows.length} {t("papers")}
        </span>
        {review.rows.length > 1 && (
          <button
            type="button"
            disabled={busy}
            onClick={() => setChosen(all ? [] : review.rows.map((row) => row.id))}
          >
            {all ? t("deselect") : t("selectAll")}
          </button>
        )}
      </div>
      {review.more && <small>{t("moreTopics", { value: review.rows.length })}</small>}
      <div className={styles.rows}>
        {review.rows.map((row) => (
          <label className={styles.row} key={row.id}>
            <input
              type="checkbox"
              checked={chosen.includes(row.id)}
              disabled={busy}
              onChange={(event) =>
                setChosen(
                  event.target.checked
                    ? [...chosen, row.id]
                    : chosen.filter((id) => id !== row.id),
                )
              }
            />
            <Change row={row} />
          </label>
        ))}
      </div>
      <div className={styles.actions}>
        <button
          className="secondary"
          type="button"
          disabled={busy}
          onClick={() => decide("deny")}
          data-grant-deny="true"
        >
          {t("deny")}
        </button>
        <button
          className="primary"
          type="button"
          data-grant-approve="true"
          disabled={busy || !chosen.length || seconds === 0}
          onClick={() => decide("approve", chosen)}
        >
          {t("approve")} {chosen.length} {t("papers")}
        </button>
      </div>
    </section>
  );
}

export function DirectionReceipt({
  client,
  review,
  refresh,
}: {
  client: StewardClient;
  review: DirectionReview;
  refresh: () => void;
}) {
  const t = useStewardT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<DirectionReview>();
  const { rows, phase } = result ?? review;
  const count = (key: Row["status"]) => rows.filter((row) => row.status === key).length;
  const undo = async () => {
    const { runId, grantId, callId, planId, conversationId } = review;
    setBusy(true);
    setError("");
    try {
      const response = await client.request(
        `/api/steward/runs/${encodeURIComponent(runId)}/undo`,
        directionReview,
        "POST",
        { grantId, callId, planId, conversationId },
      );
      setResult(response);
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("undoFailed"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className={styles.receipt} aria-label={t("receipt")}>
      <div className={styles.head} role="status">
        {phase === "undone"
          ? t("undoTotals", { value: count("undone"), other: count("preserved") })
          : t("applyTotals", { value: count("applied"), other: count("skipped"), last: count("unselected") })}
      </div>
      <details>
        <summary>{t("viewChanges", { count: rows.length })}</summary>
        <div className={styles.rows}>
          {[...rows]
            .sort((a, b) => Number(Boolean(b.conflict)) - Number(Boolean(a.conflict)))
            .map((row) => (
              <div className={styles.row} key={row.id}>
                <Change row={row} />
              </div>
            ))}
        </div>
      </details>
      {phase === "applied" && count("applied") > 0 && (
        <>
          <small>{t("undoWarning")}</small>
          <button type="button" className="secondary" disabled={busy} onClick={undo}>
            <Undo2 size={13} aria-hidden="true" />
            {t("undo")}
          </button>
        </>
      )}
      {error && <span role="alert">{error}</span>}
    </section>
  );
}
