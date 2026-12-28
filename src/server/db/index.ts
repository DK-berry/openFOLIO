import { radarTarget } from "@/server/papers/radar-evidence";
import { revise } from "../papers/review";
import { prepareDesk } from "./desk-schema";
import { closeLibrary } from "../lifecycle";
import { holdRestoredLibrary } from "../import-legacy/lease";
import { initializeReadModel, scheduleFieldIndex } from "./read-model";
import { reconcileRanks, calibrate } from "../deadlines/ccf-7th";
import { createRadarFeed } from "./radar-feed";
import { reconcilePresetScholars } from "../social/presets";
import Database from "better-sqlite3";
import { lstatSync, mkdirSync } from "node:fs";
import {
  markerExists,
  readDb,
  regular,
  requireSafe,
  requireWritableLocation,
  validRun,
} from "../import-legacy/storage";
import { currentGeneration, generationLedger, requireCurrent } from "../import-legacy/generation";
import { basename, dirname, join } from "node:path";
import { and, count, desc, eq, gte, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import {
  papers,
  radarItems,
  radarEntries,
  researchProfile,
  venues,
  directions,
} from "./schema";
import type {
  RadarInput,
  RadarEntry,
  RadarFeedItem,
  RadarItem,
  PaperInput,
  PaperImportance,
  PaperPatch,
  VenueInput,
  VenuePatch,
  DirectionInput,
  DirectionPatch,
  ProfileInput,
} from "@/shared";

function search(index: "papers_fts" | "radar_items_fts", query?: string) {
  if (!query?.trim()) return undefined;
  // Bind a literal prefix per word so punctuation never becomes an FTS operator.
  const terms = query.match(/[\p{L}\p{N}]+/gu);
  if (!terms) return sql`0`;
  const expression = terms.map((term) => `"${term}"*`).join(" AND ");
  const table = sql.identifier(index);
  const column = index === "radar_items_fts" ? radarItems.id : papers.id;
  return sql`${column} IN (SELECT id FROM ${table} WHERE ${table} MATCH ${expression})`;
}

export function paperSearch(q?: string, importance?: PaperImportance | "2+") {
  return and(
    search("papers_fts", q),
    importance === undefined
      ? undefined
      : importance === "2+"
        ? gte(papers.importance, 2)
        : eq(papers.importance, importance),
  );
}

export function shanghaiDay(now = Date.now()) {
  return new Date(now + 8 * 3600_000).toISOString().slice(0, 10);
}

// Both migration journals have shipped independently. Apply additive changes
// under the writer lock so either journal layout can upgrade in place.
function migrateReaderAndGraph(client: Database.Database) {
  client
    .transaction(() => {
      const columns = client.pragma("table_info(notes)") as { name: string }[];
      if (!columns.some(({ name }) => name === "revision")) {
        client.exec(
          "ALTER TABLE notes ADD COLUMN revision INTEGER NOT NULL DEFAULT 1",
        );
      }
      client.exec(`
      CREATE TRIGGER IF NOT EXISTS notes_legacy_revision
      AFTER UPDATE OF title, markdown ON notes
      WHEN NEW.revision = OLD.revision
        AND (NEW.title IS NOT OLD.title OR NEW.markdown IS NOT OLD.markdown)
      BEGIN
        UPDATE notes SET revision = OLD.revision + 1 WHERE id = NEW.id;
      END;
      CREATE TABLE IF NOT EXISTS scholar_graph_version (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        version INTEGER NOT NULL
      );
      INSERT OR IGNORE INTO scholar_graph_version VALUES (1, 0);
    `);
      const sources = {
        scholars: [],
        papers: [
          "title",
          "authors_json",
          "published_at",
          "doi",
          "radar_item_id",
        ],
        radar_items: [
          "title",
          "authors_json",
          "author_profiles_json",
          "published_at",
          "doi",
          "venue_id",
          "venue_full_name",
        ],
        venues: ["abbr", "full_name"],
      };
      for (const [table, fields] of Object.entries(sources)) {
        for (const event of ["INSERT", "UPDATE", "DELETE"]) {
          const changed = fields.map(
            (field) => `NEW.${field} IS NOT OLD.${field}`,
          );
          if (table === "papers") {
            changed.push(`json_extract(NEW.metadata_json, '$.venueId')
              IS NOT json_extract(OLD.metadata_json, '$.venueId')`);
          }
          if (table === "radar_items") {
            changed.push(
              "(NEW.triage_status = 'saved') IS NOT (OLD.triage_status = 'saved')",
            );
          }
          const when =
            event === "UPDATE" && changed.length
              ? "WHEN " + changed.join(" OR ")
              : "";
          client.exec(`
          CREATE TRIGGER IF NOT EXISTS graph_${table}_${event.toLowerCase()}
          AFTER ${event} ON ${table} ${when}
          BEGIN
            UPDATE scholar_graph_version SET version = version + 1 WHERE id = 1;
          END;
        `);
        }
      }
    })
    .immediate();
}

// This additive migration applies after both migration journals, including databases
// that have already advanced past the foundation journal.
function migrateStewardTurns(client: Database.Database) {
  client
    .transaction(() => {
      const columns = client.pragma("table_info(steward_messages)") as {
        name: string;
      }[];
      if (!columns.some(({ name }) => name === "model_info_json"))
        client.exec(
          "ALTER TABLE steward_messages ADD COLUMN model_info_json TEXT",
        );
      client.exec(`
      CREATE TABLE IF NOT EXISTS steward_turns (
        conversation_id TEXT NOT NULL,
        turn_id TEXT NOT NULL,
        input_hash TEXT NOT NULL,
        result_json TEXT,
        PRIMARY KEY (conversation_id, turn_id)
      );
    `);
    })
    .immediate();
}

function migratePaperImportance(client: Database.Database) {
  client
    .transaction(() => {
      const columns = client.pragma("table_info(papers)") as { name: string }[];
      if (!columns.some(({ name }) => name === "importance")) {
        client.exec(
          "ALTER TABLE papers ADD COLUMN importance INTEGER NOT NULL DEFAULT 2 CHECK (importance IN (1, 2, 3))",
        );
      }
    })
    .immediate();
}

function migratePaperCollections(client: Database.Database) {
  client
    .transaction(() => client.exec(`
    CREATE TABLE IF NOT EXISTS library_views (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL UNIQUE,
      criteria_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS paper_collections (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS paper_collections_name ON paper_collections (name);
    CREATE TABLE IF NOT EXISTS paper_collection_items (
      collection_id TEXT NOT NULL REFERENCES paper_collections(id) ON DELETE CASCADE,
      paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
      PRIMARY KEY (collection_id, paper_id)
    );
    CREATE INDEX IF NOT EXISTS paper_collection_items_by_paper ON paper_collection_items (paper_id);
    `))
    .immediate();
}

function migrateDeadlines(client: Database.Database) {
  client.transaction(() => {
    client.exec(`
      CREATE TABLE IF NOT EXISTS conference_deadlines (
        id TEXT PRIMARY KEY NOT NULL, edition_json TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS venue_release_watches (
        id TEXT PRIMARY KEY NOT NULL, watch_json TEXT NOT NULL, override INTEGER
      );
    `);
    if (!client.prepare("SELECT 1 FROM pragma_table_info('radar_items') WHERE name = 'arrival_tag'").get())
      client.exec("ALTER TABLE radar_items ADD COLUMN arrival_tag TEXT");
  }).immediate();
}

function withRank<
  T extends { rankSystem: string; abbr: string; rankValue?: string | null },
>(row: T) {
  const rank = calibrate(row.abbr);
  return row.rankSystem === "ccf" && rank.ccfNote
    ? { ...row, rankValue: rank.ccfRank }
    : row;
}
export function openRepository(filename: string, options: {
  bare?: boolean;
  desktop?: "new" | "captured" | "existing";
} = {}) {
  const existing =
    filename !== ":memory:" && !!lstatSync(filename, { throwIfNoEntry: false });
  const direct =
    !options.desktop && existing && basename(filename).toLowerCase() === "app.db";
  if (filename !== ":memory:") {
    requireWritableLocation(dirname(filename));
    if (existing) regular(filename);
  }
  if (options.desktop) {
    const original = process.env.OPENFOLIO_ORIGINAL_ROOT!;
    const root = process.env.OPENFOLIO_LIBRARY_ROOT!;
    const data = dirname(filename);
    const child = basename(data);
    requireSafe(
      dirname(root) === join(original, currentGeneration) &&
        /^[a-f0-9]{32}$/.test(basename(root)) &&
        filename === join(process.env.FOLIO_DATA_DIR!, "app.db") &&
        (data === root ||
          (dirname(data) === root &&
            child.startsWith("restored-") &&
            validRun.test(child.slice(9)))),
    );
    if (options.desktop !== "existing") {
      requireSafe(dirname(filename) === root && !markerExists(dirname(root), "entry"));
      requireSafe(markerExists(root, "app.db") === (options.desktop === "captured"));
    }
  } else if (direct) {
    // A direct path (including a CLI override) cannot opt an older app.db
    // into in-place migration. Inspect a private copy, including its WAL.
    const snapshot = readDb(dirname(filename));
    try {
      requireCurrent(snapshot.db);
      requireSafe(snapshot.unchanged());
    } catch {
      throw Error(
        "Open this library with the desktop upgrade or import it into a separate directory.",
      );
    } finally {
      snapshot.close();
    }
  }
  const lease = holdRestoredLibrary(filename);
  let client: Database.Database;
  try {
    if (filename !== ":memory:") mkdirSync(dirname(filename), { recursive: true });
    client = new Database(filename, {
      timeout: 80,
      fileMustExist:
        direct || options.desktop === "existing" || options.desktop === "captured",
    });
  } catch (error) {
    lease?.close();
    throw error;
  }
  const db = drizzle(client, { casing: "snake_case" });
  try {
    if (direct || options.desktop === "existing") requireCurrent(client);
    if (options.desktop === "captured") requireSafe(generationLedger(client).schema.generation !== currentGeneration);
    client.pragma("foreign_keys = ON");
    client.pragma("journal_mode = WAL");
    migrate(db, {
      migrationsFolder: join(process.cwd(), "src/server/db/migrations"),
    });
    // The V6 journal continues the existing SQLite migration history at 0004.
    migrate(db, { migrationsFolder: join(process.cwd(), "drizzle") });
    // Drizzle manages its own journal transactions. Keep all subsequent
    // additive changes together, including the reading desk and saved views.
    client.transaction(() => {
      client.exec(`
        CREATE INDEX IF NOT EXISTS radar_status_score ON radar_items (triage_status, ai_score);
        CREATE INDEX IF NOT EXISTS radar_venue_status ON radar_items (venue_id, triage_status);
        CREATE INDEX IF NOT EXISTS radar_entry_year ON radar_entries (stream, publication_date);
        CREATE INDEX IF NOT EXISTS radar_entry_score ON radar_entries (stream, score DESC);
        CREATE INDEX IF NOT EXISTS radar_entries_feed ON radar_entries (stream, score DESC, publication_date DESC, radar_item_id);
        CREATE INDEX IF NOT EXISTS radar_entries_item ON radar_entries (radar_item_id);
        CREATE INDEX IF NOT EXISTS radar_items_triage_feed ON radar_items (triage_status, ai_score DESC, published_at DESC);
        CREATE INDEX IF NOT EXISTS radar_items_doi ON radar_items (doi);
        CREATE TABLE IF NOT EXISTS memory_feedback_directions (
          feedback_id TEXT PRIMARY KEY REFERENCES memory_feedback(id) ON DELETE CASCADE,
          direction_id TEXT NOT NULL REFERENCES directions(id) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS memory_suggestion_directions (
          suggestion_id TEXT PRIMARY KEY REFERENCES research_memory_suggestions(id) ON DELETE CASCADE,
          direction_id TEXT NOT NULL REFERENCES directions(id) ON DELETE CASCADE
        );
      `);
      migrateReaderAndGraph(client);
      migrateStewardTurns(client);
      migratePaperImportance(client);
      migratePaperCollections(client);
      migrateDeadlines(client);
      prepareDesk(client);
      initializeReadModel(client);
      reconcileRanks(client);
      if(!options.bare)reconcilePresetScholars(db);
      if(!options.bare)db.insert(researchProfile)
        .values({ id: "local" })
        .onConflictDoNothing()
        .run();
    }).immediate();
    if (!options.bare && !options.desktop) scheduleFieldIndex(client);
  } catch (error) {
    client.close();
    lease?.close();
    throw error;
  }
  return {
    db,
    client,
    publicationIdentities: () => client.prepare<[], {
      uniqueKey: string; doi: string | null; arxivId: string | null; title: string;
    }>(`
      SELECT unique_key AS uniqueKey, doi, arxiv_id AS arxivId, title FROM radar_items
      UNION ALL SELECT unique_key, doi, arxiv_id, title FROM papers
    `).iterate(),
    radarFeed: createRadarFeed(db, client, shanghaiDay),
    isOpen: () => client.open,
    // BEGIN IMMEDIATE must fail quickly when a different process holds the writer lock.
    enqueueTransaction: <T>(
      work: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => T,
    ) => {
      const previous = client.pragma("busy_timeout", { simple: true });
      client.pragma("busy_timeout=40");
      try {
        return db.transaction(work, { behavior: "immediate" });
      } finally {
        client.pragma(`busy_timeout=${previous}`);
      }
    },
    close: () => {
      closeLibrary(client);
      client.close();
      lease?.close();
    },
    graphVersion: () =>
      db.get<{ version: number }>(
        sql`select version from scholar_graph_version where id = 1`,
      )!.version,
    health: () => db.get(sql`select 1`),
    profile: () =>
      db
        .select()
        .from(researchProfile)
        .where(eq(researchProfile.id, "local"))
        .get(),
    setProfile: (data: ProfileInput) =>
      db
        .update(researchProfile)
        .set(data)
        .where(eq(researchProfile.id, "local"))
        .returning()
        .get(),
    listVenues: () => db.select().from(venues).orderBy(venues.abbr).all(),
    getVenue: (id: string) =>
      db.select().from(venues).where(eq(venues.id, id)).get(),
    addVenue: (data: VenueInput) =>
      db.insert(venues).values(withRank(data)).returning().get(),
    updateVenue: (id: string, data: VenuePatch) => {
      const old = db.select().from(venues).where(eq(venues.id, id)).get();
      if (!old) return;
      const rank = withRank({ ...old, ...data }).rankValue;
      return db
        .update(venues)
        .set({ ...data, rankValue: rank })
        .where(eq(venues.id, id))
        .returning()
        .get();
    },
    removeVenue: (id: string) =>
      db.delete(venues).where(eq(venues.id, id)).returning().get(),
    listDirections: () =>
      db.select().from(directions).orderBy(directions.name).all(),
    getDirection: (id: string) =>
      db.select().from(directions).where(eq(directions.id, id)).get(),
    addDirection: (data: DirectionInput) =>
      db.insert(directions).values(data).returning().get(),
    updateDirection: (id: string, data: DirectionPatch) =>
      db
        .update(directions)
        .set(data)
        .where(eq(directions.id, id))
        .returning()
        .get(),
    removeDirection: (id: string) =>
      db.delete(directions).where(eq(directions.id, id)).returning().get(),
    getRadar: (id: string) =>
      db.select().from(radarItems).where(eq(radarItems.id, id)).get(),
    addRadar: (data: RadarInput) =>
      db.transaction((tx) => {
        // Direct imports are explicit user selections, independent of discovery.
        const item = tx.insert(radarItems).values(data).returning().get();
        tx.insert(radarEntries)
          .values({
            radarItemId: item.id,
            stream: "latest",
            day: shanghaiDay(),
            publicationDate: item.publishedAt?.slice(0, 10),
            score: item.aiScore ?? 0,
            directionIds: item.matchedDirectionIds,
            recommendReason: "手动导入",
          })
          .run();
        return item;
      }),
    listFeed: (stream: RadarEntry["stream"], q?: string): RadarFeedItem[] =>
      db
        .select({ item: radarItems, entry: radarEntries })
        .from(radarEntries)
        .innerJoin(radarItems, eq(radarEntries.radarItemId, radarItems.id))
        .where(
          and(
            eq(radarEntries.stream, stream),
            stream === "latest"
              ? gte(radarEntries.day, shanghaiDay(Date.now() - 29 * 86400_000))
              : undefined,
            search("radar_items_fts", q),
          ),
        )
        .orderBy(
          desc(radarEntries.score),
          desc(radarEntries.publicationDate),
          desc(radarEntries.day),
          radarEntries.id,
        )
        .all()
        .map(({ item, entry }) => ({
          ...item,
          stream,
          entryDay: entry.day,
          publicationDate: entry.publicationDate,
          entryScore: entry.score,
          recommendReason: entry.recommendReason,
          classic: entry.classic,
          matchedDirectionIds: entry.directionIds,
          matchedScholarIds: entry.scholarIds,
        })),
    listRadar: (q?: string) =>
      db
        .select()
        .from(radarItems)
        .where(search("radar_items_fts", q))
        .orderBy(
          desc(radarItems.aiScore),
          desc(radarItems.publishedAt),
          desc(radarItems.fetchedAt),
        )
        .all(),
    triage: (id: string, triageStatus: RadarItem["triageStatus"]) =>
      db.transaction((tx) => {
        const item = tx
          .update(radarItems)
          .set({ triageStatus })
          .where(eq(radarItems.id, id))
          .returning()
          .get();
        if (item && triageStatus === "saved") {
          const { key: uniqueKey, evidence } = radarTarget(tx, item);
          const {
            title,
            authors,
            abstract,
            publishedAt,
            doi,
            arxivId,
            externalUrl,
            oaPdfUrl,
            citationCount,
          } = item;
          tx.insert(papers)
            .values({
              radarItemId: id,
              directionIds: item.matchedDirectionIds,
              metadata: { publicationEvidence: evidence },
              uniqueKey,
              title,
              authors,
              abstract,
              publishedAt,
              doi,
              arxivId,
              externalUrl,
              oaPdfUrl,
              citationCount,
            })
            .onConflictDoUpdate({
              target: papers.uniqueKey,
              set: { radarItemId: id },
            })
            .run();
        }
        return item;
      }),
    countPapers: () => db.select({ total: count() }).from(papers).get()!.total,
    listPapers: (
      q?: string,
      directionId?: string,
      importance?: PaperImportance | "2+",
      sort: "importance" | "saved" = "saved",
    ) =>
      db
        .select()
        .from(papers)
        .where(
          and(
            paperSearch(q, importance),
            directionId
              ? sql`exists (select 1 from json_each(${papers.directionIds}) where value = ${directionId})`
              : undefined,
          ),
        )
        .orderBy(
          ...(sort === "importance" ? [desc(papers.importance)] : []),
          desc(papers.createdAt),
          papers.id,
        )
        .all(),
    getPaper: (id: string) =>
      db.select().from(papers).where(eq(papers.id, id)).get(),
    addPaper: (data: PaperInput) =>
      db.insert(papers).values(data).returning().get(),
    updatePaper: (id: string, { tags, title, ...data }: PaperPatch) =>
      db.transaction(tx => {
        const current = title && tx.select().from(papers).where(eq(papers.id, id)).get();
        const change = current && title && title !== current.title
          ? revise(current, { action: "edit", field: "title", value: title }) : undefined;
        return tx.update(papers).set({
          ...data,
          ...(change ?? { title }),
          ...(tags && {
            metadata: change ? { ...change.metadata, tags }
              : sql`json_set(${papers.metadata}, '$.tags', json(${JSON.stringify(tags)}))`,
          }),
        }).where(eq(papers.id, id)).returning().get();
      }),
  };
}

export type Repository = ReturnType<typeof openRepository>;
const runtime = globalThis as typeof globalThis & {
  folioRepository?: Repository;
};
// Read-only status routes must never initialize or migrate the database.
export function existingRepository() {
  const repo = runtime.folioRepository;
  return repo?.isOpen() ? repo : undefined;
}
export function repository() {
  if (!runtime.folioRepository && globalThis.openfolio?.ready)
    throw Error("Desktop library has not been verified");
  return (runtime.folioRepository ??= openRepository(
    process.env.FOLIO_DB_PATH?.trim() ||
      join(process.env.FOLIO_DATA_DIR?.trim() || "data", "app.db"),
  ));
}
