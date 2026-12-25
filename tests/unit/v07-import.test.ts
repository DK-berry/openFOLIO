import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { papers, scholars } from "@/server/db/schema";
import { writePaperNote } from "@/server/db/note-write";
import { it, expect } from "vitest";
import {
  mkdtempSync,
  realpathSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openRepository } from "@/server/db";
import { inspect, stage, verify, activate, rollback } from "@/server/import-legacy";
it("copies a live WAL, preserves all three attachment directories and switches atomically", async () => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "legacy-")));
  const src = join(tmp, "source"),
    dest = join(tmp, "target");
  const db = openRepository(join(src, "app.db"));
  const prior = openRepository(join(dest, "app.db"));
  prior.close();
  try {
    for (const dir of ["pdfs", "parsed", "clips"]) {
      mkdirSync(join(src, dir));
      writeFileSync(join(src, dir, "file"), dir);
    }
    db.client.prepare("UPDATE research_profile SET markdown=?").run("sample");
    const manifest = inspect(src);
    const before = readFileSync(join(src, "app.db-wal"));
    const staged = await stage(src, dest);
    expect(staged.attachments).toBe(3);
    expect((await verify(dest, staged.runId)).counts).toEqual(manifest.counts);
    expect(readFileSync(join(src, "app.db-wal")).equals(before)).toBe(true);
    await activate(dest, staged.runId);
    expect(readFileSync(join(dest, "active-library"), "utf8")).toBe(
      "restored-" + staged.runId,
    );
    expect(existsSync(join(dest, "app.db"))).toBe(true);
    await rollback(dest, staged.runId);
    expect(existsSync(join(dest, "active-library"))).toBe(false);
    const bad = await stage(src, dest);
    writeFileSync(
      join(dest, ".imports", bad.runId, "candidate", "pdfs", "file"),
      "changed",
    );
    await expect(activate(dest, bad.runId)).rejects.toThrow();
    expect(existsSync(join(dest, "active-library"))).toBe(false);
    symlinkSync(join(src, "app.db"), join(src, "pdfs", "link"));
    await expect(stage(src, dest)).rejects.toThrow();
    await expect(stage(src, src)).rejects.toThrow();
  } finally {
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

it("imports a six-migration database, maps legacy groups, rebuilds FTS, and never creates source sidecars", async () => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "legacy-schema-")));
  const src = join(tmp, "source"),
    dest = join(tmp, "target");
  try {
    const db = openRepository(join(src, "app.db"));
    const t = openRepository(join(dest, "app.db"));
    t.close();
    const extras = [
      "workspace_state",
      "venue_catalog_links",
      "import_runs",
      "import_job_holds",
      "backfill_page_receipts",
      "backfill_slices",
      "paper_reading_positions",
      "tool_effects",
      "action_grants",
      "steward_events",
      "steward_steps",
      "research_artifact_sources",
      "artifact_note_receipts",
      "research_artifacts",
      "steward_runs",
      "research_memories",
      "memory_settings",
      "research_memory_suggestions",
      "memory_feedback",
      "memory_cooldowns",
      "research_tasks",
      "deadline_reminder_state",
      "research_automations",
      "automation_runs",
      "automation_receipts",
    ];
    db.client.exec(
      "DROP VIEW steward_artifacts;" +
        extras.map((name) => "DROP TABLE " + name + ";").join("") +
        "DELETE FROM __drizzle_migrations WHERE created_at>1797490000000",
    );
    db.client
      .prepare(
        "UPDATE __drizzle_migrations SET hash=? WHERE created_at IN (1797307531576,1797390602287)",
      )
      .run("a".repeat(64));
    mkdirSync(join(src, "pdfs"));
    writeFileSync(join(src, "pdfs", "doc.pdf"), "synthetic");
    db.db
      .insert(papers)
      .values({
        id: "doc",
        title: "Synthetic record",
        uniqueKey: "title:test",
        externalUrl: "https://example.org",
        readProgress: 63,
        importance: 3,
        pdfPath: join(src, "pdfs", "doc.pdf"),
      })
      .run();
    writePaperNote(db, "doc", { markdown: "sample" }, "main");
    db.db
      .insert(scholars)
      .values({ openAlexId: "A1", displayName: "Researcher", group: "general_ai" })
      .run();
    db.close();
    const before = readdirSync(src);
    const summary = JSON.parse(
      execFileSync(
        process.execPath,
        [
          "--disable-warning=ExperimentalWarning",
          "scripts/import-legacy-folio.mjs",
          "inspect",
          "--source",
          src,
        ],
        { encoding: "utf8" },
      ),
    );
    expect(summary).toMatchObject({
      version: 6,
      counts: { papers: 1, notes: 1, scholars: 1 },
    });
    const cancel = new AbortController();
    cancel.abort();
    await expect(stage(src, dest, cancel.signal)).rejects.toThrow();
    const job = await stage(src, dest);
    await activate(dest, job.runId);
    expect(readdirSync(src)).toEqual(before);
    const restored = join(dest, "restored-" + job.runId);
    const result = openRepository(join(restored, "app.db"));
    try {
      expect(result.listPapers("Synthetic")[0]).toMatchObject({
        readProgress: 63,
        importance: 3,
        pdfPath: join(restored, "pdfs", "doc.pdf"),
      });
      expect(result.db.select().from(scholars).get()?.group).toBe("general");
      expect(
        result.client.prepare("SELECT jobs_paused FROM workspace_state").pluck().get(),
      ).toBe(1);
    } finally {
      result.close();
    }
    await rollback(dest, job.runId);
    expect(existsSync(join(dest, "active-library"))).toBe(false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
