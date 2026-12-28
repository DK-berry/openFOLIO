import { randomUUID } from "node:crypto";
import type { Repository } from "@/server/db";
import { planCommit, type PlanCommit, type PlanView } from "@/shared/plan-http-v2";
import { fingerprintOf } from "./identity";
import { planTaskUndo } from "./effects";
import type { PlanCheckpoint } from "./reading-plan";

type Database = Repository["client"];
export type PlanState = {
  seq: number;
  phase: "open" | "delivered" | "cancelled";
  content: {
    v: 2;
    checkpoint: PlanCheckpoint;
    permit: PlanView["permit"];
    impact?: Extract<PlanView["snapshot"], { template: "reading_plan" }>["impact"];
    missing: PlanView["gaps"];
  };
};
type Row = { seq: number; phase: PlanState["phase"]; payload: string; digest: string };
type Entry = { id: string; digest: string; seq: number };
function requireWriter(db: Database) {
  if (!db.inTransaction) throw Error("CONFLICT");
}
export function lookup(db: Database, scope: string, requestId: string) {
  return db
    .prepare(
      "SELECT plan_id id,seq,digest FROM reading_plan_requests_v2 WHERE scope=? AND request_id=?",
    )
    .get(scope, requestId) as Entry | undefined;
}
export function loadPlan(db: Database, scope: string, id: string): PlanState {
  const row = db
    .prepare("SELECT seq,phase,payload,digest FROM reading_plans_v2 WHERE scope=? AND id=?")
    .get(scope, id) as Row | undefined;
  if (!row) throw Error("NOT_FOUND");
  if (fingerprintOf([scope, id, row.seq, row.phase, row.payload]) !== row.digest)
    throw Error("CONFLICT");
  const content = JSON.parse(row.payload) as PlanState["content"];
  if (
    content.v !== 2 ||
    content.checkpoint.itemId !== id ||
    content.checkpoint.snapshot.libraryScope !== scope
  )
    throw Error("CONFLICT");
  return { seq: row.seq, phase: row.phase, content };
}
export function savePlan(
  db: Database,
  scope: string,
  state: PlanState,
  requestId: string,
  kind: string,
  requestDigest: string,
) {
  requireWriter(db);
  const { seq, phase, content } = state;
  const id = content.checkpoint.itemId;
  const payload = JSON.stringify(content);
  const digest = fingerprintOf([scope, id, seq, phase, payload]);
  if (seq === 1)
    db.prepare(
      "INSERT INTO reading_plans_v2(scope,id,seq,phase,payload,digest) VALUES(?,?,?,?,?,?)",
    ).run(scope, id, seq, phase, payload, digest);
  else if (
    db
      .prepare(
        "UPDATE reading_plans_v2 SET seq=?,phase=?,payload=?,digest=? WHERE scope=? AND id=? AND seq=?",
      )
      .run(seq, phase, payload, digest, scope, id, seq - 1).changes !== 1
  )
    throw Error("CONFLICT");
  db.prepare(
    "INSERT INTO reading_plan_requests_v2(scope,request_id,plan_id,seq,digest,kind) VALUES(?,?,?,?,?,?)",
  ).run(scope, requestId, id, seq, requestDigest, kind);
}

type Effect = Omit<PlanCommit["rows"][number], "outcome">;
type Persisted = Effect & {
  taskRevision: number;
  stamp: string;
  outcome: PlanCommit["rows"][number]["outcome"];
};
function task(db: Database, id: string) {
  const raw = db.prepare("SELECT * FROM research_tasks WHERE id=?").get(id) as
    | {
        id: string;
        revision: number;
        kind: "reading" | "custom";
        status: "open" | "done";
        paper_id: string | null;
      }
    | undefined;
  if (!raw) return;
  return {
    id: raw.id,
    revision: raw.revision,
    kind: raw.kind,
    status: raw.status,
    paperId: raw.paper_id ?? "detached",
    stamp: fingerprintOf([raw]),
  };
}
export function recordDelivery(
  db: Database,
  scope: string,
  id: string,
  requestId: string,
  effects: Effect[],
  now: number,
) {
  requireWriter(db);
  const receiptId = randomUUID();
  const recorded = effects.map(({ rowId, paperId, taskId, action }) => {
    const t = task(db, taskId);
    if (
      !t ||
      t.kind !== "reading" ||
      t.status !== "open" ||
      (action === "create" && t.paperId !== paperId)
    )
      throw Error("CONFLICT");
    return { rowId, paperId, taskId, action, taskRevision: t.revision, stamp: t.stamp };
  });
  if (!recorded.length || recorded.length > 5) throw Error("CONFLICT");
  db.prepare(
    "INSERT INTO reading_plan_receipts_v2(scope,plan_id,receipt_id,request_id,created_at,rows_digest) VALUES(?,?,?,?,?,?)",
  ).run(
    scope,
    id,
    receiptId,
    requestId,
    new Date(now).toISOString(),
    rowDigest(scope, id, receiptId, requestId, recorded),
  );
  const insert =
    db.prepare(`INSERT INTO reading_plan_rows_v2(scope,receipt_id,ordinal,row_id,paper_id,task_id,action,task_revision,stamp)
 VALUES(?,?,?,?,?,?,?,?,?)`);
  recorded.forEach(({ rowId, paperId, taskId, action, taskRevision, stamp }, i) => {
    insert.run(scope, receiptId, i, rowId, paperId, taskId, action, taskRevision, stamp);
  });
}
// Bind the complete, ordered effect list to the receipt. Never reconstruct
// which tasks we own from surviving rows, their count or live task contents.
function rowDigest(
  scope: string,
  id: string,
  receiptId: string,
  requestId: string,
  rows: Omit<Persisted, "outcome">[],
) {
  return fingerprintOf([
    scope,
    id,
    receiptId,
    requestId,
    rows.map((r) => [r.rowId, r.paperId, r.taskId, r.action, r.taskRevision, r.stamp]),
  ]);
}
function stored(db: Database, scope: string, id: string) {
  const header = db
    .prepare(
      "SELECT receipt_id receiptId,request_id requestId,undone_by undoneBy,rows_digest digest FROM reading_plan_receipts_v2 WHERE scope=? AND plan_id=?",
    )
    .get(scope, id) as
    | { receiptId: string; requestId: string; undoneBy: string | null; digest: string }
    | undefined;
  if (!header) throw Error("CONFLICT");
  const rows = db
    .prepare(
      "SELECT row_id rowId,paper_id paperId,task_id taskId,action,task_revision taskRevision,stamp,outcome FROM reading_plan_rows_v2 WHERE scope=? AND receipt_id=? ORDER BY ordinal",
    )
    .all(scope, header.receiptId) as Persisted[];
  if (rowDigest(scope, id, header.receiptId, header.requestId, rows) !== header.digest)
    throw Error("CONFLICT");
  return { ...header, rows };
}
export function delivery(db: Database, scope: string, id: string): PlanCommit {
  const { receiptId, requestId, undoneBy, rows } = stored(db, scope, id);
  const created = rows.filter((r) => r.action === "create").length,
    undone = undoneBy !== null;
  const removed = rows.filter((r) => r.outcome === "removed").length;
  return planCommit.parse({
    mode: "live",
    receiptId,
    requestId,
    committedRowIds: rows.map((r) => r.rowId),
    created,
    reused: rows.length - created,
    canUndo: !undone && created > 0,
    undone,
    undoneCount: removed,
    preservedCount: undone ? rows.length - removed : 0,
    rows: rows.map(({ rowId, paperId, taskId, action, outcome }) => ({
      rowId,
      paperId,
      taskId,
      action,
      outcome,
    })),
  });
}
export function undoDelivery(
  db: Database,
  scope: string,
  itemId: string,
  receiptId: string,
  requestId: string,
  now: number,
) {
  requireWriter(db);
  const { receiptId: storedId, undoneBy, rows } = stored(db, scope, itemId);
  if (receiptId !== storedId || undoneBy !== null || !rows.some((r) => r.action === "create"))
    throw Error("CONFLICT");
  const diff = planTaskUndo(
    {
      receiptId,
      itemId,
      libraryScope: scope,
      created: rows
        .filter((r) => r.action === "create")
        .map((r) => ({
          id: r.taskId,
          revision: r.taskRevision,
          paperId: r.paperId,
          stamp: r.stamp,
          kind: "reading",
          status: "open",
        })),
      reusedIds: rows.filter((r) => r.action === "reuse").map((r) => r.taskId),
    },
    { itemId, libraryScope: scope, tasks: rows.flatMap((r) => task(db, r.taskId) ?? []) },
  );
  for (const r of rows) {
    const outcome = diff.preserved.find((p) => p.id === r.taskId)?.reason ?? "removed";
    if (outcome === "removed") {
      if (
        !diff.removable.includes(r.taskId) ||
        task(db, r.taskId)?.stamp !== r.stamp ||
        db
          .prepare(
            "DELETE FROM research_tasks WHERE id=? AND revision=? AND status='open' AND kind='reading' AND paper_id=?",
          )
          .run(r.taskId, r.taskRevision, r.paperId).changes !== 1
      )
        throw Error("CONFLICT");
    }
    if (
      db
        .prepare(
          "UPDATE reading_plan_rows_v2 SET outcome=? WHERE scope=? AND receipt_id=? AND row_id=? AND outcome='pending'",
        )
        .run(outcome, scope, receiptId, r.rowId).changes !== 1
    )
      throw Error("CONFLICT");
  }
  if (
    db
      .prepare(
        "UPDATE reading_plan_receipts_v2 SET undone_at=?,undone_by=? WHERE scope=? AND receipt_id=? AND undone_by IS NULL",
      )
      .run(new Date(now).toISOString(), requestId, scope, receiptId).changes !== 1
  )
    throw Error("CONFLICT");
}
