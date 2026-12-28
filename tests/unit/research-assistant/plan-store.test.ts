import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { it, expect } from "vitest";
import { openRepository } from "@/server/db";
import { stage, verify } from "@/server/import-legacy";
import { createTask } from "@/server/research/tasks";
import { freezeCopiedWork, scrubWorkSnapshot } from "@/server/research/work/holds";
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

it("purges orphaned reading_plan*_v2 rows during scrubWorkSnapshot, freezeCopiedWork and legacy import while keeping delivered tasks", async () => {
  const tables = [
    "reading_plans_v2",
    "reading_plan_requests_v2",
    "reading_plan_receipts_v2",
    "reading_plan_rows_v2",
  ];
  const counts = (db: Database.Database) =>
    tables.map((t) => Number(db.prepare(`SELECT count(*) FROM "${t}"`).pluck().get()));
  const seed = (repo: ReturnType<typeof openRepository>, marker: string) => {
    const scope = noteScope(repo);
    repo.db
      .insert(papers)
      .values({
        id: "p1",
        title: "Flow study",
        uniqueKey: "title:p1",
        externalUrl: "https://example.org/p1",
      })
      .run();
    const t = createTask(repo, { kind: "reading", paperId: "p1", title: "Delivered task" })!;
    repo.client
      .prepare("INSERT INTO reading_plans_v2 VALUES(?,?,?,?,?,?)")
      .run(scope, "plan1", 1, "delivered", JSON.stringify({ quote: marker }), "digest");
    repo.client
      .prepare("INSERT INTO reading_plan_requests_v2 VALUES(?,?,?,?,?,?)")
      .run(scope, "req1", "plan1", 1, "digest", "submit");
    repo.client
      .transaction(() =>
        recordDelivery(
          repo.client,
          scope,
          "plan1",
          "req1",
          [{ rowId: "row1", paperId: "p1", taskId: t.id, action: "create" }],
          1,
        ),
      )
      .immediate();
  };

  for (const mode of ["scrub", "freeze"] as const) {
    const repo = openRepository(":memory:", { bare: true });
    try {
      seed(repo, "VERBATIM_SECRET_QUOTE");
      expect(counts(repo.client)).toEqual([1, 1, 1, 1]);
      if (mode === "scrub") scrubWorkSnapshot(repo.client);
      else freezeCopiedWork(repo.client);
      expect(counts(repo.client)).toEqual([0, 0, 0, 0]);
      if (mode === "scrub") {
        expect(
          repo.client
            .prepare("SELECT count(*) FROM v3_cache WHERE key LIKE 'reader:note-library:%'")
            .pluck()
            .get(),
        ).toBe(0);
      }
      expect(repo.client.prepare("SELECT count(*) FROM research_tasks").pluck().get()).toBe(1);
    } finally {
      repo.close();
    }
  }

  // Also verify stage/verify on a real disk DB leaves zero orphan rows and zero quote bytes.
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "plan-copy-")));
  const src = join(tmp, "source");
  const dest = join(tmp, "target");
  const sourceRepo = openRepository(join(src, "app.db"), { bare: true });
  openRepository(join(dest, "app.db"), { bare: true }).close();
  try {
    seed(sourceRepo, "VERBATIM_EXCERPT_DO_NOT_COPY");
    sourceRepo.close();
    const staged = await stage(src, dest);
    await verify(dest, staged.runId);
    const candidateDbPath = join(dest, ".imports", staged.runId, "candidate", "app.db");
    const copy = new Database(candidateDbPath, { readonly: true });
    try {
      expect(counts(copy)).toEqual([0, 0, 0, 0]);
      expect(copy.prepare("SELECT count(*) FROM research_tasks").pluck().get()).toBe(1);
    } finally {
      copy.close();
    }
    expect(readFileSync(candidateDbPath).includes(Buffer.from("VERBATIM_EXCERPT_DO_NOT_COPY"))).toBe(
      false,
    );
  } finally {
    if (sourceRepo.isOpen()) sourceRepo.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
