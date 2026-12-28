import { it, expect } from "vitest";
import { openRepository } from "@/server/db";
import { createTask } from "@/server/research/tasks";
import { papers } from "@/server/db/schema";
import { recordDelivery, delivery, undoDelivery } from "@/server/research/assistant/plan-store";
import { noteScope } from "@/server/db/note-scope";
it("records the exact persisted task and preserves all but its untouched new rows", () => {
  const repo = openRepository(":memory:", { bare: true });
  const db = repo.client;
  try {
    const scope = noteScope(repo),
      id = "plan";
    db.prepare("INSERT INTO reading_plans_v2 VALUES(?,?,?,?,?,?)").run(
      scope,
      id,
      1,
      "delivered",
      "{}",
      "test",
    );
    const rows = ["reused", "changed", "removed", "done", "missing"].map((key, i) => {
      repo.db
        .insert(papers)
        .values({
          id: key,
          title: key,
          uniqueKey: "title:" + key,
          externalUrl: "https://example.org/" + key,
        })
        .run();
      const t = createTask(repo, { kind: "reading", paperId: key, title: key })!;
      return {
        rowId: "row" + i,
        paperId: key,
        action: i === 0 ? ("reuse" as const) : ("create" as const),
        taskId: t.id,
      };
    });
    expect(() => recordDelivery(db, scope, id, "commit", rows, 1)).toThrow();
    db.transaction(() => recordDelivery(db, scope, id, "commit", rows, 1)).immediate();
    const { receiptId } = delivery(db, scope, id);
    db.exec(
      "UPDATE research_tasks SET note='edited' WHERE paper_id='changed'; UPDATE research_tasks SET status='done' WHERE paper_id='done'; DELETE FROM research_tasks WHERE paper_id='missing'",
    );
    const undo = () =>
      db.transaction(() => undoDelivery(db, scope, id, receiptId, "undo", 2)).immediate();
    db.exec(
      "CREATE TEMP TRIGGER reject_receipt BEFORE UPDATE ON reading_plan_receipts_v2 BEGIN SELECT RAISE(ABORT,'rollback'); END",
    );
    expect(undo).toThrow();
    expect(delivery(db, scope, id).undone).toBe(false);
    expect(db.prepare("SELECT count(*) FROM research_tasks").pluck().get()).toBe(4);
    db.exec("DROP TRIGGER reject_receipt");
    // Reclassifying even a single reused row must never allow deletion.
    db.exec("UPDATE reading_plan_rows_v2 SET action='create' WHERE paper_id='reused'");
    expect(undo).toThrow("CONFLICT");
    expect(db.prepare("SELECT count(*) FROM research_tasks").pluck().get()).toBe(4);
    db.exec("UPDATE reading_plan_rows_v2 SET action='reuse' WHERE paper_id='reused'");
    db.exec("SAVEPOINT broken_receipt; DELETE FROM reading_plan_rows_v2 WHERE paper_id='changed'");
    expect(() => delivery(db, scope, id)).toThrow("CONFLICT");
    expect(undo).toThrow("CONFLICT");
    db.exec("ROLLBACK TO broken_receipt; RELEASE broken_receipt");
    undo();
    expect(delivery(db, scope, id).rows.map((r) => r.outcome)).toEqual([
      "reused",
      "changed",
      "removed",
      "done",
      "missing",
    ]);
    expect(undo).toThrow();
    expect(db.prepare("SELECT count(*) FROM research_tasks").pluck().get()).toBe(3);
  } finally {
    repo.close();
  }
});
