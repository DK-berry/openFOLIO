import type Database from "better-sqlite3";

// Additive, so older engines still read their original five-column positions.
export function prepareDesk(client: Database.Database) {
  client
    .transaction(() =>
      client.exec(`
    CREATE TABLE IF NOT EXISTS reader_workspace (
      paper_id TEXT PRIMARY KEY REFERENCES papers(id) ON DELETE CASCADE,
      version TEXT NOT NULL,
      settings TEXT NOT NULL,
      session TEXT NOT NULL,
      epoch INTEGER NOT NULL,
      sequence INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS recent_reading ON paper_reading_positions(updated_at DESC);
    CREATE TABLE IF NOT EXISTS desk_state (
      singleton INTEGER PRIMARY KEY CHECK(singleton=1),
      revision INTEGER NOT NULL DEFAULT 0,
      focus TEXT
    );
    INSERT OR IGNORE INTO desk_state(singleton) VALUES(1);
    CREATE TABLE IF NOT EXISTS desk_entries (
      id TEXT PRIMARY KEY,
      paper_id TEXT REFERENCES papers(id) ON DELETE CASCADE,
      radar_id TEXT REFERENCES radar_items(id) ON DELETE CASCADE,
      rank INTEGER NOT NULL,
      removed INTEGER NOT NULL DEFAULT 0,
      anchor_json TEXT,
      changed INTEGER NOT NULL DEFAULT 0,
      CHECK ((paper_id IS NULL) <> (radar_id IS NULL))
    );
    CREATE TRIGGER IF NOT EXISTS desk_after_delete AFTER DELETE ON desk_entries BEGIN
      UPDATE desk_state SET revision=revision+1,
        focus=CASE WHEN focus=OLD.id THEN NULL ELSE focus END;
    END;
    CREATE TRIGGER IF NOT EXISTS desk_pdf_changed AFTER UPDATE OF metadata_json, pdf_path ON papers
    WHEN NEW.pdf_path IS NOT OLD.pdf_path OR
      (CASE WHEN json_valid(NEW.metadata_json) THEN json_extract(NEW.metadata_json,'$.pdfSha256') END) IS NOT (CASE WHEN json_valid(OLD.metadata_json) THEN json_extract(OLD.metadata_json,'$.pdfSha256') END)
    BEGIN
      UPDATE desk_entries SET changed=1, anchor_json=NULL
        WHERE paper_id=OLD.id AND anchor_json IS NOT NULL AND
          (NEW.pdf_path IS NULL OR (CASE WHEN json_valid(anchor_json) THEN json_extract(anchor_json,'$.version') END) IS NOT (CASE WHEN json_valid(NEW.metadata_json) THEN json_extract(NEW.metadata_json,'$.pdfSha256') END));
      UPDATE desk_state SET revision=revision+1 WHERE changes()>0;
    END;
  `),
    )
    .immediate();
}
