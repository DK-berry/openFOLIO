import { createT } from "@/i18n/core/translate";
import type { Spec as WorkMessages } from "@/i18n/messages/work/spec";
import { gapDecision } from "@/i18n/messages/work/presentation";
import zh from "@/i18n/messages/work/zh-CN";
import en from "@/i18n/messages/work/en-US";
import { randomUUID } from "node:crypto";
import type { z } from "zod";
import type { GateViewV1 } from "@/shared/work-items-v1";
import type { Repository } from "../../db";
import { InvalidInput } from "../../http";
import {
  decisionRequest,
  hash,
  hold,
  itemById,
  now,
  record,
  snapshot,
  type Item,
  type Spec,
} from "./store";
import { revision } from "./evidence";

export function requestDecision(
  repo: Repository,
  item: Item,
  misses: number,
  fingerprint: string,
) {
  const locale = (JSON.parse(item.spec_json) as Spec).output?.locale ?? "zh-CN";
  const t = createT<WorkMessages>(locale, locale === "en-US" ? en : zh);
  const gate: GateViewV1 = {
    gateId: randomUUID(),
    itemId: item.id,
    stepKey: "assemble",
    revision: 1,
    planRev: item.plan_rev,
    state: "open",
    missingPaperCount: misses,
    ...gapDecision(t, misses),
  };
  repo.client
    .prepare(
      "INSERT INTO work_gates(id,item_id,step_key,state,view_json,input_digest) VALUES(?,?,'assemble','open',?,?)",
    )
    .run(gate.gateId, item.id, JSON.stringify(gate), fingerprint);
  record(repo, item.id, "needs_you", gate.impactSummary);
}
function saveGate(
  repo: Repository,
  gate: GateViewV1,
  state: "resolved" | "cancelled",
  choice?: string,
) {
  const resolved = {
    ...gate,
    state,
    revision: gate.revision + 1,
    resolvedAt: now(),
    resolvedChoice: choice,
  };
  repo.client
    .prepare("UPDATE work_gates SET state=?,view_json=? WHERE id=? AND state='open'")
    .run(state, JSON.stringify(resolved), gate.gateId);
  return resolved;
}
function stop(repo: Repository, item: Item) {
  const { id } = item;
  const spec = JSON.parse(item.spec_json) as Spec;
  const db = repo.client;
  for (const data of db
    .prepare("SELECT view_json FROM work_gates WHERE item_id=? AND state='open'")
    .pluck()
    .all(id))
    saveGate(repo, JSON.parse(String(data)), "cancelled");
  db.prepare(
    "UPDATE work_steps SET state='skipped',lease_until=NULL,lease_epoch=lease_epoch+1,updated_at=? WHERE item_id=? AND state IN ('pending','running','waiting_gate')",
  ).run(now(), id);
  db.prepare("UPDATE work_usage SET state='unknown' WHERE item_id=? AND state='reserved'").run(
    id,
  );
  db.prepare("UPDATE work_items SET state='cancelled',updated_at=? WHERE id=?").run(now(), id);
  db.prepare("UPDATE work_steps SET output_json=NULL WHERE item_id=?").run(id);
  record(repo, id, "cancelled", spec.output?.locale === "en-US" ? "Task cancelled" : "已取消工单");
}
export function cancelItem(repo: Repository, id: string) {
  return repo.client
    .transaction(() => {
      const item = itemById(repo, id);
      if (!item) return;
      if (["queued", "running", "needs_you"].includes(item.state)) stop(repo, item);
      return { item: snapshot(repo, itemById(repo, id)!) };
    })
    .immediate();
}
function retry(repo: Repository, item: Item, spec: Spec) {
  // Reuse successful, unchanged evidence. Never repeat an uncertain request
  // without a human decision, or reset the original item's spending ledger.
  const db = repo.client;
  const kept = new Set<string>();
  spec.paperIds.forEach((paperId, i) => {
    const key = "extract:" + i;
    const result = db
      .prepare(
        "SELECT input_digest FROM work_steps WHERE item_id=? AND step_key=? AND state='succeeded'",
      )
      .pluck()
      .get(item.id, key);
    if (
      result === revision(repo.getPaper(paperId)) &&
      !db
        .prepare("SELECT 1 FROM work_usage WHERE item_id=? AND step_key=? AND state='unknown'")
        .get(item.id, key)
    )
      kept.add(key);
  });
  const steps = db
    .prepare("SELECT step_key FROM work_steps WHERE item_id=?")
    .pluck()
    .all(item.id) as string[];
  for (const step of steps)
    if (!kept.has(step))
      db.prepare(
        "UPDATE work_steps SET state='pending',attempt=0,lease_epoch=lease_epoch+1,lease_until=NULL,output_json=NULL,input_digest=NULL,summary=NULL,updated_at=? WHERE item_id=? AND step_key=?",
      ).run(now(), item.id, step);
  db.prepare(
    "UPDATE work_items SET state='queued',plan_rev=plan_rev+1,updated_at=? WHERE id=?",
  ).run(now(), item.id);
  record(repo, item.id, "queued", spec.output?.locale === "en-US" ? "Rechecking within the original budget" : "按原预算重新核对");
}
export function decideItem(
  repo: Repository,
  id: string,
  decision: z.infer<typeof decisionRequest>,
) {
  const db = repo.client;
  return db
    .transaction(() => {
      const item = itemById(repo, id);
      if (!item) return;
      const row = db
        .prepare("SELECT view_json,input_digest FROM work_gates WHERE id=? AND item_id=?")
        .get(decision.gateId, id) as { view_json: string; input_digest: string } | undefined;
      if (!row) return;
      const gate: GateViewV1 = JSON.parse(row.view_json);
      const conflict = () =>
        Response.json(
          {
            error: "工单、来源或决策已变化，请刷新后重试",
            currentRevision: gate.revision,
            currentPlanRev: item.plan_rev,
          },
          { status: 409, headers: { "Cache-Control": "no-store", "X-OpenFOLIO-Reason": "CONFLICT" } },
        );
      if (hold(repo, item)) return conflict();
      const digest = hash([id, decision]);
      const receipt = db
        .prepare("SELECT request_hash,receipt_json FROM work_receipts WHERE request_id=?")
        .get(decision.requestId) as { request_hash: string; receipt_json: string } | undefined;
      if (receipt)
        return receipt.request_hash === digest
          ? { ...JSON.parse(receipt.receipt_json), deduplicated: true }
          : conflict();
      if (
        item.state !== "needs_you" ||
        gate.state !== "open" ||
        gate.revision !== decision.revision ||
        gate.planRev !== decision.planRev ||
        item.plan_rev !== decision.planRev ||
        (gate.expiresAt && Date.parse(gate.expiresAt) <= Date.now())
      )
        return conflict();
      const choice = decision.choice;
      if (
        !gate.options.some((o) => o.id === choice) ||
        !["deliver_with_gaps", "retry", "cancel"].includes(choice)
      )
        throw new InvalidInput("请选择当前决策提供的选项");
      const spec: Spec = JSON.parse(item.spec_json);
      if (
        choice === "deliver_with_gaps" &&
        (!item.artifact_id ||
          row.input_digest !== hash(spec.paperIds.map((k) => revision(repo.getPaper(k)))))
      )
        return conflict();
      const resolved = saveGate(repo, gate, "resolved", choice);
      if (choice === "cancel") stop(repo, item);
      else if (choice === "retry") retry(repo, item, spec);
      else {
        spec.doneCriteria.allowDeliveryWithGaps = true;
        db.prepare(
          "UPDATE work_steps SET state='succeeded',summary=?,updated_at=? WHERE item_id=? AND step_key=?",
        ).run(spec.output?.locale === "en-US" ? "Gaps retained as requested" : "已按决定保留缺口", now(), id, gate.stepKey);
        db.prepare(
          "UPDATE work_items SET state='delivered',spec_json=?,plan_rev=plan_rev+1,updated_at=? WHERE id=?",
        ).run(JSON.stringify(spec), now(), id);
        db.prepare("UPDATE work_steps SET output_json=NULL WHERE item_id=?").run(id);
        record(repo, id, "delivered", spec.output?.locale === "en-US" ? "Delivered with gaps as requested" : "已按决定保留缺口并交付");
      }
      const result = { item: snapshot(repo, itemById(repo, id)!), gate: resolved };
      db.prepare(
        "INSERT INTO work_receipts(request_id,item_id,request_hash,gate_id,receipt_json,created_at) VALUES(?,?,?,?,?,?)",
      ).run(decision.requestId, id, digest, gate.gateId, JSON.stringify(result), now());
      return { ...result, deduplicated: false };
    })
    .immediate();
}
