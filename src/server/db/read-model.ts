import type Database from "better-sqlite3";
import { stopping } from "../lifecycle";

type Client = Database.Database;
export const derivedTables = new Set([
  "platform_due",
  "read_model_revision",
  "radar_feed_facts",
  "radar_feed_directions",
  "radar_search_keys",
]);

// v1 coalesced only the empty string. Normalize both dates exactly as the
// field filter does. Leave the original columns untouched for cursor order.
const effectiveDate = "coalesce(nullif(trim(publication_date),''),trim(published_at))";
const projectionVersion = 2;

export function dataRevision(client: Client) {
  return client
    .prepare("SELECT version FROM read_model_revision WHERE id=1")
    .pluck()
    .get() as number;
}

// Caller-owned transactions can roll back, then reuse their revision. Keep
// those snapshots separate from committed data and from any later writers.
export function projectionRevision(client: Client, column: "version" | "gallery_version", nested: boolean) {
  const token = nested ? `${column} || ':' || total_changes() || ':' || (SELECT data_version FROM pragma_data_version)` : column;
  return client.prepare(`SELECT ${token} FROM read_model_revision WHERE id=1`).pluck().get() as number | string;
}

// A persistent counter is visible to all writers and rolls back with edits.
// Only linked venue changes can affect the gallery's live paper projection.
function initializeGalleryRevision(client: Client) {
  if (!client.prepare("SELECT 1 FROM pragma_table_info('read_model_revision') WHERE name='gallery_version'").get())
    client.exec("ALTER TABLE read_model_revision ADD COLUMN gallery_version INTEGER NOT NULL DEFAULT 0");

  const area = "h.kind='area' AND h.image_path IS NOT NULL";
  for (const [table, update, affects] of [
    ["highlights", "UPDATE", (row: string) => `${row}.kind='area' AND ${row}.image_path IS NOT NULL`],
    ["figure_clip_meta", "UPDATE", () => "1"],
    ["papers", "UPDATE OF title,metadata_json,published_at,radar_item_id", (row: string) =>
      `EXISTS (SELECT 1 FROM highlights h WHERE h.paper_id=${row}.id AND ${area})`],
    ["radar_items", "UPDATE OF venue_id,venue_full_name", (row: string) =>
      `EXISTS (SELECT 1 FROM papers p JOIN highlights h ON h.paper_id=p.id WHERE p.radar_item_id=${row}.id AND ${area})`],
    ["venues", "UPDATE OF abbr,full_name", (row: string) =>
      `EXISTS (SELECT 1 FROM highlights h JOIN papers p ON p.id=h.paper_id
        LEFT JOIN radar_items r ON r.id=p.radar_item_id WHERE ${area} AND coalesce(
          CASE WHEN json_valid(p.metadata_json) THEN json_extract(p.metadata_json,'$.venueId') END,r.venue_id)=${row}.id)`],
  ] as const) {
    for (const [op, event, rows] of [
      ["insert", "INSERT", ["new"]], ["delete", "DELETE", ["old"]], ["update", update, ["old", "new"]],
    ] as const) {
      client.exec(`CREATE TRIGGER IF NOT EXISTS revision_gallery_${table}_${op} AFTER ${event} ON ${table}
        WHEN ${rows.map(affects).join(" OR ")}
        BEGIN UPDATE read_model_revision SET gallery_version=gallery_version+1 WHERE id=1; END`);
    }
  }
}

// These are projections, never a source of truth for a restored library.
export function rebuildFeed(client: Client) {
  client.exec(`
    DELETE FROM radar_feed_facts;
    DELETE FROM radar_feed_directions;
    INSERT INTO radar_feed_facts SELECT * FROM feed_source;
    UPDATE radar_search_keys SET dirty=1;
    UPDATE read_model_revision SET initialized=${projectionVersion}, version=version+1;
  `);
  if (client.prepare("SELECT 1 FROM radar_feed_facts LIMIT 1").get())
    client.exec(`
    ANALYZE radar_feed_facts;ANALYZE radar_feed_directions;
  `);
}

// arrival_tag is added by the historical startup patch after Drizzle runs.
export function initializeReadModel(client: Client) {
  client
    .transaction(() => {
      for (const table of [
        "radar_items",
        "radar_entries",
        "papers",
        "venues",
        "scholars",
        "directions",
        "interest_settings",
        "interest_signals",
        "interest_overrides",
      ]) {
        for (const op of ["insert", "delete", "update"]) {
          client.exec(`CREATE TRIGGER IF NOT EXISTS revision_${table}_${op} AFTER ${op} ON ${table}
          BEGIN UPDATE read_model_revision SET version=version+1; END`);
        }
      }
      initializeGalleryRevision(client);
      const initialized = client.prepare("SELECT initialized FROM read_model_revision").pluck().get();
      if (initialized !== projectionVersion) client.exec("DROP VIEW IF EXISTS feed_source");
      client.exec(`
      CREATE VIEW IF NOT EXISTS feed_source AS
        SELECT e.id entry_id,i.id,e.stream,e.day,e.publication_date,e.score,e.classic,
          e.direction_ids_json,e.scholar_ids_json,i.venue_id,i.published_at,i.triage_status,
          i.ai_score,i.citation_count,json_extract(i.authors_json,'$[0]') first_author,
          ${effectiveDate} effective_date,i.fetched_at,i.arrival_tag
        FROM radar_entries e JOIN radar_items i ON i.id=e.radar_item_id;
      CREATE TRIGGER IF NOT EXISTS feed_added AFTER INSERT ON radar_feed_facts BEGIN
        INSERT INTO radar_feed_directions SELECT DISTINCT new.stream,value,new.id
          FROM json_each(new.direction_ids_json) WHERE typeof(value)='text';
        INSERT INTO radar_search_keys(entry_id) VALUES(new.entry_id)
          ON CONFLICT(entry_id) DO UPDATE SET dirty=1;
      END;
      CREATE TRIGGER IF NOT EXISTS feed_removed AFTER DELETE ON radar_feed_facts BEGIN
        DELETE FROM radar_feed_directions WHERE stream=old.stream AND item_id=old.id;
        UPDATE radar_search_keys SET dirty=1 WHERE entry_id=old.entry_id;
      END;
      CREATE TRIGGER IF NOT EXISTS entry_added AFTER INSERT ON radar_entries BEGIN
        DELETE FROM radar_feed_facts WHERE entry_id=new.id OR (stream=new.stream AND id=new.radar_item_id);
        INSERT INTO radar_feed_facts SELECT * FROM feed_source WHERE entry_id=new.id;
      END;
      CREATE TRIGGER IF NOT EXISTS entry_changed AFTER UPDATE ON radar_entries BEGIN
        DELETE FROM radar_feed_facts WHERE entry_id=old.id;
        INSERT INTO radar_feed_facts SELECT * FROM feed_source WHERE entry_id=new.id;
      END;
      CREATE TRIGGER IF NOT EXISTS entry_removed AFTER DELETE ON radar_entries BEGIN
        DELETE FROM radar_feed_facts WHERE entry_id=old.id;
      END;
      CREATE TRIGGER IF NOT EXISTS feed_review AFTER UPDATE OF triage_status ON radar_items BEGIN
        UPDATE radar_feed_facts SET triage_status=new.triage_status WHERE id=new.id;
      END;
      CREATE TRIGGER IF NOT EXISTS feed_item_changed AFTER UPDATE OF
        venue_id,published_at,ai_score,citation_count,authors_json,fetched_at,arrival_tag,
        title,abstract,doi,arxiv_id,ai_tldr,venue_full_name,author_profiles_json ON radar_items BEGIN
        DELETE FROM radar_feed_facts WHERE id=old.id;
        INSERT INTO radar_feed_facts SELECT * FROM feed_source WHERE id=new.id;
      END;
    `);
      for (const [event, id] of [
        ["INSERT", "new"],
        ["DELETE", "old"],
        ["UPDATE OF full_name,abbr", "new"],
      ]) {
        client.exec(`CREATE TRIGGER IF NOT EXISTS search_venue_${event.split(" ")[0]} AFTER ${event} ON venues BEGIN
        UPDATE radar_search_keys SET dirty=1 WHERE entry_id IN
          (SELECT entry_id FROM radar_feed_facts WHERE venue_id=${id}.id);
        END`);
      }
      if (initialized === 1) {
        // Updating the projection in place leaves FTS and the direction
        // postings alone. Most libraries have no non-canonical dates at all.
        client.exec(`
          UPDATE radar_feed_facts SET effective_date=${effectiveDate}
            WHERE effective_date IS NOT ${effectiveDate};
          UPDATE read_model_revision SET initialized=${projectionVersion}, version=version+1;
        `);
      } else if (initialized !== projectionVersion) {
        rebuildFeed(client);
      }
    })
    .immediate();
}

// The trigram index is a disposable accelerator. Keep the resumable queue
// and FTS writes in one short transaction and yield between batches.
const queued = new WeakSet<Client>();
export function scheduleFieldIndex(client: Client) {
  if (queued.has(client) || stopping()) return;
  queued.add(client);
  const work = () => {
    queued.delete(client);
    if (!client.open || stopping()) return;
    try {
      if (
        !client.prepare("SELECT 1 FROM radar_search_keys WHERE dirty=1 LIMIT 1").get()
      )
        return;
      client
        .transaction(() => {
          if (
            !client
              .prepare(
                "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='radar_fields_fts'",
              )
              .get()
          ) {
            client.exec("UPDATE radar_search_keys SET dirty=1");
          }
          client.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS radar_fields_fts USING fts5(
        body,tokenize='trigram case_sensitive 1',detail=none,content='',contentless_delete=1
      )`);
          const high = client
            .prepare(
              "SELECT max(doc) FROM (SELECT doc FROM radar_search_keys WHERE dirty=1 ORDER BY doc LIMIT 128)",
            )
            .pluck()
            .get() as number | null;
          if (high !== null) {
            client.exec(`
          DELETE FROM radar_fields_fts WHERE rowid IN (SELECT doc FROM radar_search_keys WHERE dirty=1 AND doc<=${high});
          INSERT INTO radar_fields_fts(rowid,body)
            SELECT k.doc, concat_ws(char(31),radar_lower(i.title),radar_lower(i.abstract),
              radar_lower(i.doi),radar_lower(i.arxiv_id),radar_lower(i.ai_tldr),
              radar_lower(i.venue_full_name),radar_lower(e.recommend_reason),
              (SELECT group_concat(radar_lower(value),char(31)) FROM json_each(i.authors_json)),
              (SELECT group_concat(radar_lower(json_extract(value,'$.affiliation')),char(31)) FROM json_each(i.author_profiles_json)),
              radar_lower(v.abbr),radar_lower(v.full_name))
            FROM radar_search_keys k JOIN radar_entries e ON e.id=k.entry_id
              JOIN radar_items i ON i.id=e.radar_item_id LEFT JOIN venues v ON v.id=i.venue_id WHERE k.dirty=1 AND k.doc<=${high};
          DELETE FROM radar_search_keys WHERE dirty=1 AND doc<=${high} AND NOT EXISTS
            (SELECT 1 FROM radar_entries WHERE id=entry_id);
          UPDATE radar_search_keys SET dirty=0 WHERE dirty=1 AND doc<=${high};
        `);
          }
        })
        .immediate();
      scheduleFieldIndex(client);
    } catch {
      // Busy writers and SQLite builds without contentless_delete are safe.
      // A later search can retry and always verifies unindexed rows directly.
    }
  };
  setImmediate(work).unref();
}

export function fieldCandidates(client: Client, term: string) {
  const chars = Array.from(term);
  if (chars.length < 3 || term.includes("\0")) return;
  const grams = new Set<string>();
  for (let i = 0; i < chars.length - 2 && grams.size < 12; i++)
    grams.add(
      '"' +
        chars
          .slice(i, i + 3)
          .join("")
          .replaceAll('"', '""') +
        '"',
    );
  try {
    scheduleFieldIndex(client);
    return client
      .prepare(
        `SELECT entry_id FROM radar_search_keys WHERE dirty=1
      UNION ALL SELECT entry_id FROM radar_search_keys WHERE dirty=0 AND doc IN
      (SELECT rowid FROM radar_fields_fts WHERE radar_fields_fts MATCH ?)`,
      )
      .pluck()
      .all([...grams].join(" AND ")) as string[];
  } catch {
    return;
  }
}
