import type {
  PersistedChatTurn,
  TurnMetadata,
} from "@/components/steward/chat-contract";
import { randomUUID } from "node:crypto";
import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import type {
  AuthorProfile,
  ConnectorType,
  VenueEdition,
  RadarItem,
  Highlight,
  Job,
  Paper,
  ResearchProfile,
  StewardMessage,
  Venue,
} from "../../shared/domain";
import { DEFAULT_PAPER_IMPORTANCE } from "../../shared/domain";
import type { SharedWork } from "../../shared/v4";

const key = () => text().primaryKey().$defaultFn(randomUUID);
const now = () => new Date().toISOString();
const timestamps = () => ({
  createdAt: text().notNull().$defaultFn(now),
  updatedAt: text().notNull().$defaultFn(now).$onUpdate(now),
});
const strings = (name: string) =>
  text(name, { mode: "json" }).$type<string[]>().notNull().default([]);
const enabled = () => integer({ mode: "boolean" }).notNull().default(true);

export const researchProfile = sqliteTable("research_profile", {
  id: text({ enum: ["local"] })
    .primaryKey()
    .default("local"),
  markdown: text().notNull().default(""),
  details: text("details_json", { mode: "json" })
    .$type<ResearchProfile["details"]>()
    .notNull()
    .default({
      researchLines: [],
      theories: [],
      technologies: [],
      preferences: [],
      exclusions: [],
    }),
  updatedAt: text().notNull().$defaultFn(now).$onUpdate(now),
});
export const venues = sqliteTable("venues", {
  id: key(),
  abbr: text().notNull().unique(),
  fullName: text().notNull(),
  kind: text().$type<Venue["kind"]>().notNull(),
  rankSystem: text().$type<Venue["rankSystem"]>().notNull(),
  rankValue: text(),
  connectorType: text().$type<ConnectorType>().notNull(),
  connectorConfig: text("connector_config_json", { mode: "json" })
    .$type<Venue["connectorConfig"]>()
    .notNull(),
  homeUrl: text(),
  logoPath: text(),
  enabled: enabled(),
  managedBy: text().$type<Venue["managedBy"]>().notNull().default("user"),
  ...timestamps(),
});
export const venueEditions = sqliteTable(
  "venue_editions",
  {
    id: key(),
    venueId: text()
      .notNull()
      .references(() => venues.id, { onDelete: "cascade" }),
    year: integer().notNull(),
    label: text().notNull(),
    sourceUri: text(),
    status: text().$type<VenueEdition["status"]>().notNull().default("idle"),
    paperCount: integer().notNull().default(0),
    lastSyncedAt: text(),
    lastError: text(),
  },
  (t) => [uniqueIndex("edition_label").on(t.venueId, t.year, t.label)],
);
export const directions = sqliteTable("directions", {
  id: key(),
  name: text().notNull(),
  slug: text().notNull().unique(),
  color: text().notNull(),
  keywords: strings("keywords_json"),
  exclude: strings("exclude_json"),
  rubricPrompt: text().notNull(),
  weight: real().notNull(),
  enabled: enabled(),
});
function publication() {
  return {
    id: key(),
    uniqueKey: text().notNull().unique(),
    title: text().notNull(),
    authors: strings("authors_json"),
    abstract: text(),
    publishedAt: text(),
    doi: text(),
    arxivId: text(),
    externalUrl: text().notNull(),
    oaPdfUrl: text(),
    citationCount: integer(),
  };
}
export const conferenceDeadlines = sqliteTable("conference_deadlines", {
  id: text().primaryKey(),
  edition: text("edition_json", { mode: "json" }).$type<import("../deadlines/types").Edition>().notNull(),
  updatedAt: text().notNull().$defaultFn(now).$onUpdate(now),
});

export const venueReleaseWatches = sqliteTable("venue_release_watches", {
  id: text().primaryKey(),
  watch: text("watch_json", { mode: "json" }).$type<import("../deadlines/types").ReleaseWatch>().notNull(),
  override: integer({ mode: "boolean" }),
});

// Keep arrival_tag out of default projections consumed by strict legacy radar
// contracts. The list endpoint explicitly projects it for tagged items.
export const radarItems = sqliteTable(
  "radar_items",
  {
    ...publication(),
    venueId: text().references(() => venues.id, { onDelete: "set null" }),
    editionId: text().references(() => venueEditions.id, {
      onDelete: "set null",
    }),
    aiScore: real(),
    aiTldr: text(),
    aiTransferNote: text(),
    matchedDirectionIds: strings("matched_direction_ids_json"),
    authorProfiles: text("author_profiles_json", { mode: "json" })
      .$type<AuthorProfile[]>()
      .notNull()
      .default([]),
    venueFullName: text(),
    venueTier: text(),
    triageStatus: text()
      .$type<RadarItem["triageStatus"]>()
      .notNull()
      .default("new"),
    fetchedAt: text().notNull().$defaultFn(now),
  },
  (t) => [index("radar_priority").on(t.aiScore, t.publishedAt)],
);
export const papers = sqliteTable("papers", {
  ...publication(),
  directionIds: strings("direction_ids_json"),
  radarItemId: text()
    .unique()
    .references(() => radarItems.id, { onDelete: "set null" }),
  pdfStatus: text().$type<Paper["pdfStatus"]>().notNull().default("none"),
  pdfPath: text(),
  parsedMdPath: text(),
  readStatus: text().$type<Paper["readStatus"]>().notNull().default("unread"),
  readProgress: real().notNull().default(0),
  importance: integer()
    .$type<Paper["importance"]>()
    .notNull()
    .default(DEFAULT_PAPER_IMPORTANCE),
  briefMd: text(),
  transferMd: text(),
  metadata: text("metadata_json", { mode: "json" })
    .$type<Paper["metadata"]>()
    .notNull()
    .default({}),
  ...timestamps(),
});
const paperId = () =>
  text()
    .notNull()
    .references(() => papers.id, { onDelete: "cascade" });
export const libraryViews = sqliteTable("library_views", {
  id: key(),
  name: text().notNull().unique(),
  // Parse each row independently, including malformed JSON from old backups.
  criteriaJson: text().notNull(),
  ...timestamps(),
});
export const paperCollections = sqliteTable("paper_collections", {
  id: key(),
  name: text().notNull(),
}, (t) => [uniqueIndex("paper_collections_name").on(t.name)]);
export const paperCollectionItems = sqliteTable("paper_collection_items", {
  collectionId: text().notNull()
    .references(() => paperCollections.id, { onDelete: "cascade" }),
  paperId: paperId(),
}, (t) => [
  primaryKey({ columns: [t.collectionId, t.paperId] }),
  index("paper_collection_items_by_paper").on(t.paperId),
]);
export const highlights = sqliteTable(
  "highlights",
  {
    id: key(),
    paperId: paperId(),
    page: integer().notNull(),
    rects: text("rects_json", { mode: "json" })
      .$type<Highlight["rects"]>()
      .notNull(),
    text: text().notNull(),
    color: text().notNull(),
    annotation: text(),
    kind: text({ enum: ["text", "area"] })
      .notNull()
      .default("text"),
    imagePath: text(),
    ...timestamps(),
  },
  (t) => [index("highlights_by_paper").on(t.paperId, t.page)],
);
const noteColumns = () => ({
  id: key(),
  paperId: paperId(),
  title: text().notNull(),
  markdown: text().notNull(),
  ...timestamps(),
});

// Keep the existing Note projection for exports and MCP resource contracts.
export const notes = sqliteTable("notes", noteColumns(), (t) => [
  index("notes_by_paper").on(t.paperId),
]);
export const revisionedNotes = sqliteTable(
  "notes",
  {
    ...noteColumns(),
    // Both projections share Drizzle's casing cache for the physical table.
    revision: integer("revision").notNull().default(1),
  },
  (t) => [index("notes_by_paper").on(t.paperId)],
);
export const jobs = sqliteTable(
  "jobs",
  {
    id: key(),
    kind: text().$type<Job["kind"]>().notNull(),
    status: text().$type<Job["status"]>().notNull().default("pending"),
    payload: text("payload_json", { mode: "json" })
      .$type<Job["payload"]>()
      .notNull(),
    attempts: integer().notNull().default(0),
    lastError: text(),
    runAt: text().notNull().$defaultFn(now),
    ...timestamps(),
  },
  (t) => [index("jobs_schedule").on(t.status, t.runAt)],
);
export const stewardMessages = sqliteTable(
  "steward_messages",
  {
    id: key(),
    conversationId: text().notNull(),
    role: text().$type<StewardMessage["role"]>().notNull(),
    content: text().notNull(),
    toolName: text(),
    toolInput: text("tool_input_json", { mode: "json" }).$type<
      StewardMessage["toolInput"]
    >(),
    toolResult: text("tool_result_json", { mode: "json" }).$type<
      StewardMessage["toolResult"]
    >(),
    modelInfo: text("model_info_json", { mode: "json" }).$type<TurnMetadata>(),
    createdAt: text().notNull().$defaultFn(now),
  },
  (t) => [index("messages_history").on(t.conversationId, t.createdAt)],
);

export const stewardTurns = sqliteTable(
  "steward_turns",
  {
    conversationId: text().notNull(),
    turnId: text().notNull(),
    inputHash: text().notNull(),
    result: text("result_json", { mode: "json" }).$type<PersistedChatTurn>(),
  },
  (t) => [primaryKey({ columns: [t.conversationId, t.turnId] })],
);

export const scholars = sqliteTable(
  "scholars",
  {
    id: key(),
    openAlexId: text().notNull().unique(),
    displayName: text().notNull(),
    displayNameZh: text(),
    orcid: text(),
    affiliation: text(),
    manualFields: strings("manual_fields_json"),
    bio: text().notNull().default(""),
    source: text({ enum: ["preset", "openalex", "manual"] })
      .notNull()
      .default("preset"),
    githubUrl: text(),
    hIndex: integer(),
    worksCount: integer(),
    citedByCount: integer(),
    topics: strings("topics_json"),
    group: text().notNull().default("primary"),
    followedAt: text(),
    lastSyncedAt: text(),
    homepageUrl: text(),
    googleScholarUrl: text(),
    dblpUrl: text(),
    linksCheckedAt: text(),
    ...timestamps(),
  },
  (t) => [index("scholars_follow").on(t.followedAt)],
);

export const pulseItems = sqliteTable(
  "pulse_items",
  {
    id: key(),
    source: text({ enum: ["hf", "github", "scholar", "arxiv"] }).notNull(),
    externalId: text().notNull(),
    day: text().notNull(),
    canonicalKey: text().notNull(),
    title: text().notNull(),
    summaryZh: text(),
    url: text().notNull(),
    publishedAt: text(),
    observedAt: text().notNull(),
    evidence: text("evidence_json", { mode: "json" })
      .$type<Record<string, unknown>>()
      .notNull(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("pulse_daily").on(t.source, t.externalId, t.day),
    index("pulse_day_key").on(t.day, t.canonicalKey),
  ],
);

export const radarEntries = sqliteTable(
  "radar_entries",
  {
    id: key(),
    radarItemId: text()
      .notNull()
      .references(() => radarItems.id, { onDelete: "cascade" }),
    stream: text({ enum: ["latest", "backfill"] }).notNull(),
    day: text().notNull(),
    publicationDate: text(),
    score: real().notNull(),
    recommendReason: text().notNull(),
    directionIds: strings("direction_ids_json"),
    scholarIds: strings("scholar_ids_json"),
    classic: integer({ mode: "boolean" }).notNull().default(false),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("entry_once").on(t.stream, t.radarItemId),
    index("entry_day").on(t.stream, t.day, t.score),
  ],
);

export const v3Cache = sqliteTable("v3_cache", {
  key: text().primaryKey(),
  value: text("value_json", { mode: "json" }).$type<unknown>().notNull(),
  expiresAt: text().notNull(),
});

export const scholarEdges = sqliteTable(
  "scholar_edges",
  {
    id: key(),
    sourceScholarId: text()
      .notNull()
      .references(() => scholars.id, { onDelete: "cascade" }),
    targetScholarId: text()
      .notNull()
      .references(() => scholars.id, { onDelete: "cascade" }),
    weight: integer().notNull().default(1),
    sharedWorks: text("shared_works_json", { mode: "json" })
      .$type<SharedWork[]>()
      .notNull()
      .default([]),
    updatedAt: text().notNull().$defaultFn(now).$onUpdate(now),
  },
  (t) => [
    uniqueIndex("scholar_edge_pair").on(t.sourceScholarId, t.targetScholarId),
  ],
);

// A deletion survives automatic seeding and author harvesting. Retain only the identifier.
export const deletedScholars = sqliteTable("deleted_scholars", {
  openAlexId: text().primaryKey(),
});

export const dailySerendipity = sqliteTable("daily_serendipity", {
  day: text().primaryKey(),
  title: text().notNull(),
  authors: strings("authors_json"),
  venue: text().notNull().default(""),
  year: integer(),
  discipline: text().notNull(),
  externalUrl: text().notNull(),
  doi: text(),
  abstract: text().notNull().default(""),
  whyReadZh: text().notNull(),
  crossDomainInsightZh: text().notNull(),
  sharpTakeZh: text().notNull(),
  savedPaperId: text().references(() => papers.id, { onDelete: "set null" }),
  createdAt: text().notNull().$defaultFn(now),
});

// V4 news responses are strict and forward every selected column. Keep their
// projection stable while exposing the complete table to V6 news writers.
const newsColumns = () => ({
  id: key(),
  day: text().notNull(),
  category: text().notNull(),
  firstSeenAt: text(),
  batchSlot: text(),
  headlineZh: text().notNull(),
  summaryZh: text(),
  sourceName: text().notNull(),
  sourceUrl: text().notNull(),
  publishedAt: text(),
  rank: integer().notNull().default(0),
  createdAt: text().notNull().$defaultFn(now),
});
export const newsItems = sqliteTable("news_items", newsColumns());
export const newsItemsV6 = sqliteTable(
  "news_items",
  {
    ...newsColumns(),
    commentaryZh: text().notNull().default(""),
    newsKind: text({
      enum: ["community", "conference", "industry", "official"],
    })
      .notNull()
      .default("industry"),
    conferenceTag: text(),
  },
  (t) => [
    uniqueIndex("news_day_url").on(t.day, t.sourceUrl),
    index("news_day_rank").on(t.day, t.rank),
  ],
);

export const newsInteractions = sqliteTable(
  "news_interactions",
  {
    id: key(),
    newsItemId: text()
      .notNull()
      .references(() => newsItems.id, { onDelete: "cascade" }),
    category: text().notNull(),
    keywords: strings("keywords_json"),
    sourceName: text().notNull(),
    action: text({ enum: ["click", "like", "dismiss"] }).notNull(),
    createdAt: text().notNull().$defaultFn(now),
  },
  (t) => [
    index("news_interactions_item_idx").on(t.newsItemId),
    index("news_interactions_created_idx").on(t.createdAt),
  ],
);
export const venueCoverage = sqliteTable("venue_coverage", {
  venueId: text()
    .primaryKey()
    .references(() => venues.id, { onDelete: "cascade" }),
  status: text({ enum: ["pending", "complete", "partial", "failed", "unavailable"] })
    .notNull()
    .default("pending"),
  yearsCovered: text().notNull().default(""),
  totalScanned: integer().notNull().default(0),
  matchedCount: integer().notNull().default(0),
  providerUsed: text(),
  lastScannedAt: text(),
  lastError: text(),
  updatedAt: text().notNull().$defaultFn(now).$onUpdate(now),
});

// Immutable copy of pre-annual-ledger summary rows. Preserved for audit
// evidence when the mutable `venue_coverage` row becomes an annual aggregate.
export const venueCoverageLegacy = sqliteTable("venue_coverage_legacy", {
  venueId: text()
    .primaryKey()
    .references(() => venues.id, { onDelete: "cascade" }),
  status: text({
    enum: ["pending", "complete", "partial", "failed", "unavailable"],
  })
    .notNull()
    .default("pending"),
  yearsCovered: text().notNull().default(""),
  totalScanned: integer().notNull().default(0),
  matchedCount: integer().notNull().default(0),
  providerUsed: text(),
  lastScannedAt: text(),
  lastError: text(),
  updatedAt: text().notNull().$defaultFn(now),
  preservedAt: text().notNull().$defaultFn(now),
});

// Annual ledger for venue coverage. The summary `venue_coverage` row is
// rebuilt from these per-year records so a historical sweep never erases an
// already verified year (for example a completed 2026 coverage scan).
export const venueYearCoverage = sqliteTable(
  "venue_year_coverage",
  {
    venueId: text()
      .notNull()
      .references(() => venues.id, { onDelete: "cascade" }),
    year: integer().notNull(),
    status: text({
      enum: ["pending", "complete", "partial", "failed", "unavailable"],
    })
      .notNull()
      .default("pending"),
    yearsCovered: text().notNull().default(""),
    totalScanned: integer().notNull().default(0),
    matchedCount: integer().notNull().default(0),
    providerUsed: text(),
    lastScannedAt: text(),
    lastError: text(),
    // Version of the scan rules that produced this row. ARCH rows older than
    // abstract enrichment must be re-checked instead of blindly reused.
    evidenceVersion: integer().notNull().default(0),
    updatedAt: text().notNull().$defaultFn(now).$onUpdate(now),
  },
  (t) => [primaryKey({ columns: [t.venueId, t.year] })],
);

export const paperMatrixRows = sqliteTable(
  "paper_matrix_rows",
  {
    id: key(),
    paperId: paperId(),
    directionId: text().references(() => directions.id, {
      onDelete: "set null",
    }),
    problemZh: text().notNull().default(""),
    theoryAnchor: text().notNull().default(""),
    methodZh: text().notNull().default(""),
    datasetEval: text().notNull().default(""),
    limitationZh: text().notNull().default(""),
    researchGapZh: text().notNull().default(""),
    mode: text().notNull().default("llm"),
    ...timestamps(),
  },
  (t) => [uniqueIndex("matrix_paper_once").on(t.paperId)],
);
