import { beforeWork } from "./legacy-schema";
import { once } from "node:events";
import { execFileSync, spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { papers, scholars } from "@/server/db/schema";
import { writePaperNote } from "@/server/db/note-write";
import Database from "better-sqlite3";
import { venueInput } from "@/shared";
import { it, expect, vi } from "vitest";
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
    for (const name of db.client
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type='trigger' AND (name LIKE 'revision_%' OR name LIKE 'entry_%' OR name LIKE 'feed_%' OR name LIKE 'search_venue_%')",
      )
      .pluck()
      .all())
      db.client.exec("DROP TRIGGER " + name);
    db.client.exec("DROP VIEW feed_source");
    beforeWork(db.client);
    const extras = [
      "desk_entries",
      "desk_state",
      "reader_workspace",
      "library_views",
      "read_model_revision",
      "radar_feed_facts",
      "radar_feed_directions",
      "radar_search_keys",
      "memory_feedback_directions",
      "memory_suggestion_directions",
      "memory_suggestion_details",
      "paper_qa_turns",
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
      "DROP VIEW steward_artifacts; DROP TRIGGER desk_pdf_changed;" +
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

it("does not steal a live switch, recovers a crashed v7 import and calibrates before opening", async () => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "switch-crash-")));
  const src = join(tmp, "source"),
    dest = join(tmp, "target");
  for (const name of ["TEMP", "TMP", "TMPDIR"]) vi.stubEnv(name, tmp);
  try {
    const from = openRepository(join(src, "app.db"));
    from.addVenue(
      venueInput.parse({
        abbr: "IJCAI",
        fullName: "IJCAI",
        kind: "conference",
        connectorType: "dblp",
        rankSystem: "ccf",
      }),
    );
    beforeWork(from.client);
    from.client.exec(`
      UPDATE venues SET rank_value='A';
      DROP TABLE paper_qa_turns;
      ALTER TABLE research_tasks DROP COLUMN source_url;
      ALTER TABLE research_tasks DROP COLUMN radar_item_id;
      ALTER TABLE workspace_state DROP COLUMN onboarding_completed;
      DELETE FROM __drizzle_migrations WHERE created_at>=1797490009000;
    `);
    from.close();
    openRepository(join(dest, "app.db")).close();
    expect(inspect(src).version).toBe(9);
    const { runId } = await stage(src, dest);
    const privateParent = join(
      tmp,
      "openfolio-import-" + (process.getuid?.() ?? "user"),
    );
    // Pause an independent importer during verification with the OS lock held.
    const child = spawn(
      process.execPath,
      [
        "--disable-warning=ExperimentalWarning",
        "--import",
        "./scripts/register-source.mjs",
        "--input-type=module",
        "-e",
        `
      import fs from "node:fs";
      import {syncBuiltinESMExports} from "node:module";
      const copy=fs.copyFileSync;
      fs.copyFileSync=(...args)=>{
        copy(...args);
        if(String(args[1]).includes("folio-snapshot-")){
          process.send("locked");
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10000);
        }
      };
      syncBuiltinESMExports();
      const {activate}=await import("./src/server/import-legacy/index.ts");
      await activate(process.argv[1],process.argv[2]);`,
        dest,
        runId,
      ],
      { stdio: ["ignore", "ignore", "inherit", "ipc"] },
    );
    const exited = once(child, "exit");
    try {
      expect((await Promise.race([once(child, "message"), exited]))[0]).toBe("locked");
      await expect(activate(dest, runId)).rejects.toMatchObject({
        code: "SQLITE_BUSY",
      });
      expect(existsSync(join(dest, "active-library"))).toBe(false);
      expect(inspect(src).version).toBe(9);
      expect(readdirSync(privateParent)).toHaveLength(1);
    } finally {
      child.kill("SIGKILL");
      await exited;
    }
    expect(readdirSync(privateParent)).toHaveLength(1);
    await activate(dest, runId);
    expect(readdirSync(privateParent)).toHaveLength(0);
    const copy = new Database(join(dest, "restored-" + runId, "app.db"), {
      readonly: true,
    });
    try {
      expect(
        copy.prepare("SELECT rank_value FROM venues WHERE abbr='IJCAI'").pluck().get(),
      ).toBe("B");
      expect(
        copy.prepare("SELECT onboarding_completed FROM workspace_state").pluck().get(),
      ).toBe(1);
    } finally {
      copy.close();
    }
    await rollback(dest, runId);
    expect(existsSync(join(dest, "active-library"))).toBe(false);
  } finally {
    vi.unstubAllEnvs();
    rmSync(tmp, { recursive: true, force: true });
  }
}, 20000);
