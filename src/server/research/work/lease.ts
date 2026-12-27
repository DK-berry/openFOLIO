import type { Repository } from "../../db";
import type { WorkStepViewV1 } from "@/shared/work-items-v1";
import { hold, itemById, modelRoute, now, record, usage, type Item, type Spec } from "./store";

export const leaseMs = 15000;
export type Claim = {
  item: Item;
  spec: Spec;
  step: string;
  kind: WorkStepViewV1["kind"];
  epoch: number;
  uncertain: boolean;
};
function fail(repo: Repository, id: string, key: string, spec: Spec) {
  const db = repo.client;
  const reason = spec.output?.locale === "en-US"
    ? "This step stopped. Your progress is saved. Check the sources and submit again."
    : "此步骤未能安全完成。已保留进度，请检查来源后重新提交。";
  db.prepare(
    "UPDATE work_steps SET state='failed',lease_until=NULL,summary=?,updated_at=? WHERE item_id=? AND step_key=?",
  ).run(reason, now(), id, key);
  db.prepare(
    "UPDATE work_items SET state='failed',error_summary=?,updated_at=? WHERE id=?",
  ).run(reason, now(), id);
  record(repo, id, "failed", reason);
}
export function claim(repo: Repository): Claim | undefined {
  const db = repo.client;
  if (!db.prepare("SELECT 1 FROM work_items WHERE state IN ('queued','running') LIMIT 1").get())
    return;
  return db
    .transaction(() => {
      const rows = db
        .prepare(
          `SELECT i.*,s.step_key,s.kind,s.lease_epoch,s.attempt FROM work_items i
 JOIN work_steps s ON s.item_id=i.id
 WHERE i.state IN ('queued','running') AND (s.state='pending' OR (s.state='running' AND coalesce(s.lease_until,0)<=?))
 AND NOT EXISTS (SELECT 1 FROM work_steps e WHERE e.item_id=i.id AND e.position<s.position AND e.state NOT IN ('succeeded','skipped'))
 AND NOT EXISTS (SELECT 1 FROM work_holds h WHERE h.kind='item' AND h.object_id=i.id)
 ORDER BY i.updated_at,i.id`,
        )
        .all(Date.now()) as (Item & {
        step_key: string;
        kind: Claim["kind"];
        lease_epoch: number;
        attempt: number;
      })[];
      for (const item of rows) {
        if (hold(repo, item)) continue;
        const step = item.step_key;
        const spec = JSON.parse(item.spec_json) as Spec;
        db.prepare(
          "UPDATE work_usage SET state='unknown' WHERE item_id=? AND step_key=? AND state='reserved'",
        ).run(item.id, step);
        // After another crash the previous reservation is already marked
        // unknown. Only an explicit human retry resets the attempt window.
        const uncertain =
          item.attempt > 0 &&
          !!db
            .prepare(
              "SELECT 1 FROM work_usage WHERE item_id=? AND step_key=? AND state='unknown' AND lease_epoch>?",
            )
            .get(item.id, step, item.lease_epoch - item.attempt);
        if (item.attempt >= 3) {
          fail(repo, item.id, step, spec);
          continue;
        }
        const epoch = item.lease_epoch + 1;
        db.prepare(
          "UPDATE work_steps SET state='running',attempt=attempt+1,lease_epoch=?,lease_until=?,updated_at=? WHERE item_id=? AND step_key=?",
        ).run(epoch, Date.now() + leaseMs, now(), item.id, step);
        db.prepare("UPDATE work_items SET state='running',updated_at=? WHERE id=?").run(
          now(),
          item.id,
        );
        record(
          repo,
          item.id,
          item.attempt ? "recovered" : "started",
          uncertain
            ? (spec.output?.locale === "en-US"
                ? "Previous result unknown. Checking local sources only."
                : "上次调用结果未知，只核对本地材料")
            : step,
        );
        return {
          item,
          spec,
          step,
          kind: item.kind,
          epoch,
          uncertain,
        };
      }
    })
    .immediate();
}
// Every irreversible action rechecks the physical library, current revision,
// pause/cancel state, lease epoch and expiry while holding the writer lock.
export function guarded<T>(repo: Repository, c: Claim, work: () => T) {
  if (!repo.isOpen()) return;
  const db = repo.client;
  return db
    .transaction(() => {
      const item = itemById(repo, c.item.id);
      if (
        !item ||
        item.state !== "running" ||
        item.plan_rev !== c.item.plan_rev ||
        hold(repo, item)
      )
        return;
      if (
        !db
          .prepare(
            "SELECT 1 FROM work_steps WHERE item_id=? AND step_key=? AND state='running' AND lease_epoch=? AND lease_until>?",
          )
          .get(item.id, c.step, c.epoch, Date.now())
      )
        return;
      return work();
    })
    .immediate();
}
export function reserve(repo: Repository, c: Claim, tokens: number) {
  return !!guarded(repo, c, () => {
    if (
      c.uncertain ||
      !c.item.route_digest ||
      modelRoute(c.spec)?.digest !== c.item.route_digest
    )
      return false;
    const meter = usage(repo, c.item, c.spec);
    if (meter.callsUsed >= meter.maxCalls || meter.tokensUsed + tokens > meter.maxTokens)
      return false;
    repo.client
      .prepare(
        "INSERT INTO work_usage(item_id,step_key,lease_epoch,state,tokens) VALUES(?,?,?,'reserved',?)",
      )
      .run(c.item.id, c.step, c.epoch, tokens);
    return true;
  });
}
export function settle(repo: Repository, c: Claim, tokens?: number) {
  const exact = Number.isSafeInteger(tokens) && !!tokens && tokens > 0;
  // Unreported usage keeps the full reservation. It cannot be spent again.
  repo.client
    .prepare(
      `UPDATE work_usage SET state=?,tokens=coalesce(?,tokens)
 WHERE item_id=? AND step_key=? AND lease_epoch=? AND state='reserved'`,
    )
    .run(exact ? "settled" : "unknown", exact ? tokens : null, c.item.id, c.step, c.epoch);
}
export function failClaim(repo: Repository, c: Claim) {
  guarded(repo, c, () => {
    settle(repo, c);
    fail(repo, c.item.id, c.step, c.spec);
  });
}
