"use client";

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
const source = { explicit: "指定方向", keywords: "关键词匹配", linked: "雷达关联" };
const reason = {
  identity: "文献已移除或替换",
  field: "方向已被修改",
  proposal: "匹配依据或目标方向已变更",
  missing: "原方向已移除",
};
const outcome = {
  pending: "",
  unselected: "未选",
  applied: "已写入",
  skipped: "已跳过",
  undone: "已撤销",
  preserved: "保留现状",
};
function Change({ row }: { row: Row }) {
  return (
    <span className={styles.change}>
      <strong>{row.title}</strong>
      <span className={styles.diff}>
        <span>{row.from.join("、") || "未分类"}</span>
        <ArrowRight aria-label="改为" size={13} />
        <span>{row.to.join("、") || "未分类"}</span>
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
      aria-label="审阅文献方向"
      className={styles.picker}
      data-steward-grant-card="true"
    >
      <div className={styles.head}>
        <ListChecks size={16} aria-hidden="true" />
        <strong>审阅文献方向</strong>
        <span>{seconds === 0 ? "已过期" : seconds != null && `${seconds} 秒内确认`}</span>
      </div>
      <div className={styles.tools}>
        <span aria-live="polite">
          已选 {chosen.length} / {review.rows.length} 篇
        </span>
        {review.rows.length > 1 && (
          <button
            type="button"
            disabled={busy}
            onClick={() => setChosen(all ? [] : review.rows.map((row) => row.id))}
          >
            {all ? "取消全选" : "全选"}
          </button>
        )}
      </div>
      {review.more && <small>仅显示前 {review.rows.length} 篇，完成后可再次补齐。</small>}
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
          拒绝
        </button>
        <button
          className="primary"
          type="button"
          data-grant-approve="true"
          disabled={busy || !chosen.length || seconds === 0}
          onClick={() => decide("approve", chosen)}
        >
          批准 {chosen.length} 篇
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
      setError(e instanceof Error ? e.message : "撤销未完成，请重试");
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className={styles.receipt} aria-label="文献方向回执">
      <div className={styles.head} role="status">
        {phase === "undone"
          ? `已撤销 ${count("undone")} 篇 · 保留 ${count("preserved")} 篇`
          : `已写入 ${count("applied")} 篇 · 跳过 ${count("skipped")} 篇 · 未选 ${count("unselected")} 篇`}
      </div>
      <details>
        <summary>查看 {rows.length} 篇方向变更明细</summary>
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
          <small>仅撤销当前值仍与本次写入一致的方向。手改后又改回相同值的也会撤销。</small>
          <button type="button" className="secondary" disabled={busy} onClick={undo}>
            <Undo2 size={13} aria-hidden="true" />
            撤销本次方向修改
          </button>
        </>
      )}
      {error && <span role="alert">{error}</span>}
    </section>
  );
}
