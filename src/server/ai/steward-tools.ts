import { stewardText } from "./steward-output";
import { radarTarget } from "@/server/papers/radar-evidence";
import { calibrate } from "../deadlines/ccf-7th";
import { stewardHref } from "@/shared/steward-navigation";
import { isDeepStrictEqual } from "node:util";
import {
  and,
  count,
  desc,
  eq,
  gte,
  inArray,
  lt,
  ne,
  or,
  sql,
  type SQLWrapper,
} from "drizzle-orm";
import { z } from "zod";
import venuePresets from "../../../data/presets/venues.seed.json";
import {
  direction,
  directionInput,
  id,
  label,
  paper,
  profile,
  radarItem,
  venue,
  venueEdition,
  venueInput,
  type Job,
  type Venue,
} from "@/shared";
import type { Repository } from "@/server/db";
import { runRadarSync, syncInput } from "@/server/pipeline/radar-sync";
import {
  directions,
  jobs,
  papers,
  radarItems,
  researchProfile,
  venueEditions,
  venues,
} from "@/server/db/schema";

type ToolDatabase = Pick<
  Repository["db"],
  "select" | "insert" | "update" | "delete" | "transaction"
>;

type ToolResult = {
  ok: boolean;
  summary: string;
  data: z.output<ReturnType<typeof z.json>>;
  mutated: boolean;
};

function result(
  summary: string,
  data: ToolResult["data"],
  mutated = false,
): ToolResult {
  return { ok: true, summary, data, mutated };
}

export function toolFailure(summary: string): ToolResult {
  return { ok: false, summary, data: null, mutated: false };
}

function defineTool<
  T extends z.ZodType,
  R extends ToolResult | Promise<ToolResult>,
>(
  schema: T,
  description: string,
  run: (db: ToolDatabase, input: z.output<T>) => R,
) {
  return {
    description,
    parameters: z.toJSONSchema(schema, { io: "input" }),
    execute(db: ToolDatabase, input: unknown) {
      const parsed = schema.safeParse(input);
      if (parsed.success) return run(db, parsed.data);
      return toolFailure(stewardText("没能确认操作条件，请检查你的要求后再试", "Check the action and its options, then try again"));
    },
  };
}

const empty = z.strictObject({});
const filters = {
  enabled: z.boolean().optional(),
  search: label.optional(),
};
const venueRef = { id: id.optional(), abbr: label.optional() };
const directionRef = {
  id: id.optional(),
  name: label.optional(),
  slug: direction.shape.slug.optional(),
};
const byVenue = z
  .strictObject(venueRef)
  .refine(({ id, abbr }) => Boolean(id) !== Boolean(abbr), "提供 id 或 abbr");
const byDirection = z
  .strictObject(directionRef)
  .refine(
    ({ id, name, slug }) => [id, name, slug].filter(Boolean).length === 1,
    "提供 id、name 或 slug",
  );

function findVenue(db: ToolDatabase, ref: z.infer<typeof byVenue>) {
  return db
    .select()
    .from(venues)
    .where(
      ref.id
        ? eq(venues.id, ref.id)
        : sql`lower(${venues.abbr}) = lower(${ref.abbr})`,
    )
    .orderBy(venues.abbr)
    .all();
}

function findDirection(db: ToolDatabase, ref: z.infer<typeof byDirection>) {
  if (ref.id)
    return db.select().from(directions).where(eq(directions.id, ref.id)).all();
  const column = ref.slug ? directions.slug : directions.name;
  return db
    .select()
    .from(directions)
    .where(sql`lower(${column}) = lower(${ref.slug ?? ref.name})`)
    .all();
}

function directionSlug(name: string) {
  return name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/^-+|-+$/g, "");
}

function changedFields<Row extends object>(row: Row, patch: Partial<Row>) {
  return Object.entries(patch)
    .filter(([key, value]) => !isDeepStrictEqual(row[key as keyof Row], value))
    .map(([key]) => key);
}

function matchesSearch(search: string | undefined, ...values: string[]) {
  return (
    !search ||
    values.some((value) => value.toLowerCase().includes(search.toLowerCase()))
  );
}

const venueUpdate = venue
  .pick({
    abbr: true,
    fullName: true,
    kind: true,
    rankSystem: true,
    rankValue: true,
    connectorType: true,
    connectorConfig: true,
    homeUrl: true,
    enabled: true,
  })
  .partial()
  .required({ abbr: true });
const directionUpdate = direction
  .omit({ id: true })
  .partial()
  .required({ name: true });

const score = radarItem.shape.aiScore.unwrap();
const pageLimit = z.int().min(1).max(30).default(10);
const scopes = ["all", "top_conferences", "priority"] as const;
const scopeNames = {
  top_conferences: "顶会来源",
  priority: "优先来源",
};
const presetVenues = new Map(
  venuePresets.venues.map((row) => [row.abbr.toLowerCase(), row]),
);
function inScope(
  row: Venue,
  scope: (typeof scopes)[number],
  presetOnly = false,
) {
  if (scope === "all")
    return !presetOnly || presetVenues.get(row.abbr.toLowerCase())?.kind === row.kind;
  if (scope === "priority") return row.connectorConfig.priority === true;
  return (
    row.kind === "conference" &&
    ((row.rankSystem === "ccf" && row.rankValue === "A") ||
      /CCF[- ]A|顶会/i.test(row.rankValue ?? ""))
  );
}

function venueCounts(rows: { kind: Venue["kind"]; total: number }[]) {
  const totals = new Map(rows.map(({ kind, total }) => [kind, total]));
  return {
    conferences: totals.get("conference") ?? 0,
    journals: totals.get("journal") ?? 0,
    preprints: totals.get("preprint") ?? 0,
    feeds: totals.get("feed") ?? 0,
  };
}

function searchText(query: string, ...columns: SQLWrapper[]) {
  return or(
    ...columns.map(
      (column) => sql`instr(lower(${column}), lower(${query})) > 0`,
    ),
  );
}

function oneLine(value: string | null) {
  return value?.replace(/\s+/g, " ").trim() || null;
}

const triageStatus = {
  save: "saved",
  dismiss: "dismissed",
  restore: "new",
} as const;
const triageLabel = { save: "收藏", dismiss: "略过", restore: "恢复" };

function saveRadarPaper(db: ToolDatabase, row: typeof radarItems.$inferSelect) {
  const { key: uniqueKey, evidence } = radarTarget(db, row);
  const {
    id,
    title,
    authors,
    abstract,
    publishedAt,
    doi,
    arxivId,
    externalUrl,
    oaPdfUrl,
    citationCount,
    venueId,
    editionId,
    aiScore,
    aiTldr,
    aiTransferNote,
    matchedDirectionIds,
  } = row;
  const inserted = db
    .insert(papers)
    .values({
      radarItemId: id,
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
      metadata: {
        source: "triage",
        publicationEvidence: evidence,
        venueId,
        editionId,
        aiScore,
        aiTldr,
        aiTransferNote,
        matchedDirectionIds,
      },
    })
    .onConflictDoNothing({ target: papers.uniqueKey })
    .run();
  if (inserted.changes) return true;
  const linked = db
    .update(papers)
    .set({
      radarItemId: id,
      oaPdfUrl: sql`coalesce(${papers.oaPdfUrl}, ${oaPdfUrl})`,
    })
    .where(
      and(
        eq(papers.uniqueKey, uniqueKey),
        sql`${papers.radarItemId} IS NOT ${id} OR (${papers.oaPdfUrl} IS NULL AND ${oaPdfUrl} IS NOT NULL)`,
      ),
    )
    .run();
  return linked.changes > 0;
}

const syncCounts = z.object({
  scanned: z.int().nonnegative().optional(),
  fetched: z.int().nonnegative().optional(),
  filtered: z.int().nonnegative().optional(),
  inserted: z.int().nonnegative().optional(),
  updated: z.int().nonnegative().optional(),
  duplicates: z.int().nonnegative().optional(),
  failedVenues: z.array(z.object({ abbr: label })).optional(),
  failedVenueIds: z.array(id).default([]),
  venueIds: z.array(id).default([]),
});

function syncReport(db: ToolDatabase, job: Job) {
  const parsed = syncCounts.safeParse(job.payload);
  const {
    scanned,
    fetched,
    filtered,
    inserted,
    updated,
    duplicates,
    failedVenues,
    failedVenueIds,
    venueIds,
  } = parsed.success ? parsed.data : { failedVenueIds: [], venueIds: [] };
  const failed =
    failedVenues?.map(({ abbr }) => abbr) ??
    (failedVenueIds.length
      ? db
          .select({ abbr: venues.abbr })
          .from(venues)
          .where(inArray(venues.id, failedVenueIds))
          .orderBy(venues.abbr)
          .all()
          .map(({ abbr }) => abbr)
      : []);
  const failedCount = failedVenues?.length ?? failedVenueIds.length;
  const scannedCount = scanned ?? fetched;
  const kept =
    inserted === undefined || updated === undefined
      ? undefined
      : inserted + updated;
  const summary = [
    job.status === "failed"
      ? stewardText("刷新未完成", "Refresh incomplete")
      : job.status === "running"
        ? stewardText("正在刷新新论文", "Refreshing papers")
        : stewardText("刷新完成", "Refresh complete"),
    scannedCount === undefined ? null : stewardText(`扫描 ${scannedCount} 篇`, `scanned ${scannedCount}`),
    kept === undefined
      ? null
      : stewardText(`保留 ${kept} 篇（新增 ${inserted} 篇，更新 ${updated} 篇）`, `kept ${kept} (${inserted} new, ${updated} updated)`),
    filtered === undefined ? null : stewardText(`筛掉 ${filtered} 篇`, `filtered out ${filtered}`),
    duplicates ? stewardText(`合并 ${duplicates} 篇重复论文`, `duplicates merged: ${duplicates}`) : null,
    job.status === "running"
      ? null
      : stewardText(`失败来源 ${failedCount} 个${failed.length ? `（${failed.join("、")}）` : ""}`, `failed sources: ${failedCount}${failed.length ? ` (${failed.join(", ")})` : ""}`),
    job.status === "failed" &&
    venueIds.length === 0 &&
    job.payload.source === "connectors"
      ? stewardText("这个范围里没有启用的来源", "no sources are enabled in this scope")
      : null,
  ]
    .filter(Boolean)
    .join(stewardText("，", ", "));
  return {
    summary,
    data: {
      scanned: scannedCount ?? null,
      kept: kept ?? null,
      filtered: filtered ?? null,
      inserted: inserted ?? null,
      updated: updated ?? null,
      failedVenues: failedCount,
      failedVenueAbbrs: failed,
    },
  };
}

const radarSyncTool = defineTool(
  z
    .strictObject({
      scope: z.enum([...scopes, "venue_abbrs"]).default("all"),
      venueAbbrs: z.array(label).min(1).max(100).optional(),
      limit: syncInput.shape.limit.describe("每个来源最多读取的论文篇数"),
    })
    .refine(
      ({ scope, venueAbbrs }) =>
        (scope === "venue_abbrs") === Boolean(venueAbbrs),
    ),
  "立即刷新新论文并返回结果。默认刷新所有已启用来源，也可只刷新顶会、优先来源或指定简称的来源。这不会更改关注设置。",
  async (db, { scope, venueAbbrs, limit }) => {
    const abbrs = new Set(venueAbbrs?.map((abbr) => abbr.toLowerCase()));
    const venueIds = db
      .select()
      .from(venues)
      .where(eq(venues.enabled, true))
      .all()
      .filter((row) =>
        scope === "venue_abbrs"
          ? abbrs.has(row.abbr.toLowerCase())
          : inScope(row, scope),
      )
      .map(({ id }) => id);
    const { job } = await runRadarSync({ venueIds, limit, useLlm: true });
    const { summary, data } = syncReport(db, job);
    return {
      ok: job.status === "succeeded",
      summary,
      data,
      mutated: Boolean(data.kept),
    };
  },
);

const profileDetails = profile.shape.details.partial();
const tools = {
  list_radar_items: defineTool(
    z.strictObject({
      status: z.enum(["new", "saved", "dismissed", "all"]).default("new"),
      minScore: score.optional(),
      directionId: id.optional(),
      directionQuery: label.optional(),
      search: label.optional(),
      limit: pageLimit,
    }),
    "查看新论文或论文筛选记录。按相关度排序，可按状态、最低分数、研究兴趣或搜索词筛选。推荐值得读的新论文时先用此工具。",
    (db, { status, minScore, directionId, directionQuery, search, limit }) => {
      const matchingDirection = and(
        directionId ? eq(directions.id, directionId) : undefined,
        directionQuery
          ? searchText(
              directionQuery,
              directions.name,
              directions.slug,
              directions.keywords,
            )
          : undefined,
      );
      const where = and(
        status === "all" ? undefined : eq(radarItems.triageStatus, status),
        minScore === undefined ? undefined : gte(radarItems.aiScore, minScore),
        matchingDirection
          ? sql`exists (
          select 1 from json_each(${radarItems.matchedDirectionIds}) as matched
          join ${directions} on ${directions.id} = matched.value where ${matchingDirection}
        )`
          : undefined,
        search
          ? searchText(
              search,
              radarItems.title,
              radarItems.abstract,
              radarItems.authors,
              venues.abbr,
            )
          : undefined,
      );
      const base = db
        .select({
          id: radarItems.id,
          title: radarItems.title,
          venueAbbr: venues.abbr,
          year: sql<
            number | null
          >`coalesce(cast(substr(${radarItems.publishedAt}, 1, 4) as integer), ${venueEditions.year})`,
          score: radarItems.aiScore,
          summary: radarItems.aiTldr,
          transferNote: radarItems.aiTransferNote,
          externalUrl: radarItems.externalUrl,
        })
        .from(radarItems)
        .leftJoin(venues, eq(radarItems.venueId, venues.id));
      const items = base
        .leftJoin(venueEditions, eq(radarItems.editionId, venueEditions.id))
        .where(where)
        .orderBy(
          desc(radarItems.aiScore),
          desc(radarItems.publishedAt),
          desc(radarItems.fetchedAt),
          radarItems.id,
        )
        .limit(limit)
        .all()
        .map((row) => ({
          ...row,
          summary: oneLine(row.summary),
          transferNote: oneLine(row.transferNote),
        }));
      const { total } = db
        .select({ total: count() })
        .from(radarItems)
        .leftJoin(venues, eq(radarItems.venueId, venues.id))
        .where(where)
        .get()!;
      return result(
        total ? stewardText(`找到 ${total} 篇符合条件的论文`, `Matching papers: ${total}`) : stewardText("没有找到符合条件的论文", "No papers matched"),
        { total, items },
      );
    },
  ),
  triage_radar_items: defineTool(
    z
      .strictObject({
        action: z.enum(["save", "dismiss", "restore"]),
        ids: z.array(id).min(1).max(1000).optional(),
        maxScore: score
          .optional()
          .describe(
            "严格低于此分数。收藏或略过只匹配待看论文，恢复只匹配已略过的论文。",
          ),
      })
      .refine(({ ids, maxScore }) => Boolean(ids) !== (maxScore !== undefined)),
    "批量收藏、略过或恢复论文。提供论文编号列表，或用一个分数阈值处理所有符合条件的论文。",
    (db, { action, ids, maxScore }) =>
      db.transaction(
        (tx) => {
          const goal = triageStatus[action];
          const where = ids
            ? inArray(radarItems.id, [...new Set(ids)])
            : and(
                lt(radarItems.aiScore, maxScore!),
                eq(
                  radarItems.triageStatus,
                  action === "restore" ? "dismissed" : "new",
                ),
              );
          const examples: { id: string; title: string }[] = [];
          let affected = 0;
          if (action === "save") {
            for (const row of tx.select().from(radarItems).where(where).all()) {
              const saved = saveRadarPaper(tx, row);
              if (row.triageStatus !== goal) {
                tx.update(radarItems)
                  .set({ triageStatus: goal })
                  .where(eq(radarItems.id, row.id))
                  .run();
              } else if (!saved) continue;
              affected++;
              if (examples.length < 5)
                examples.push({ id: row.id, title: row.title });
            }
          } else {
            const changed = tx
              .update(radarItems)
              .set({ triageStatus: goal })
              .where(and(where, ne(radarItems.triageStatus, goal)))
              .returning({ id: radarItems.id, title: radarItems.title })
              .all();
            affected = changed.length;
            examples.push(...changed.slice(0, 5));
          }
          return result(
            stewardText(`已${triageLabel[action]} ${affected} 篇论文`, `${({ save: "Saved", dismiss: "Skipped", restore: "Restored" })[action]} ${affected} paper${affected === 1 ? "" : "s"}`),
            { affected, examples },
            affected > 0,
          );
        },
        { behavior: "immediate" },
      ),
  ),
  set_tracking_scope: defineTool(
    z.strictObject({ scope: z.enum(scopes) }),
    "一键修改关注范围。可开启全部推荐来源、只保留顶会或只保留优先来源。",
    (db, { scope }) =>
      db.transaction(
        (tx) => {
          const rows = tx.select().from(venues).orderBy(venues.abbr).all();
          if (!rows.length) return toolFailure(stewardText("还没有可关注的来源", "No sources available to follow"));
          const enabled: string[] = [];
          const paused: string[] = [];
          const enableIds: string[] = [];
          const pauseIds: string[] = [];
          for (const row of rows) {
            const matches = inScope(row, scope, true);
            const shouldEnable = matches || (scope === "all" && row.enabled);
            if (matches) enabled.push(row.abbr);
            else if (scope !== "all") paused.push(row.abbr);
            if (shouldEnable && !row.enabled) enableIds.push(row.id);
            if (!shouldEnable && row.enabled) pauseIds.push(row.id);
          }
          if (enableIds.length)
            tx.update(venues)
              .set({ enabled: true })
              .where(inArray(venues.id, enableIds))
              .run();
          if (pauseIds.length)
            tx.update(venues)
              .set({ enabled: false })
              .where(inArray(venues.id, pauseIds))
              .run();
          const changed = enableIds.length + pauseIds.length;
          const summary =
            scope === "all"
              ? stewardText(`已启用全部推荐来源（${enabled.length} 个）`, `Enabled all ${enabled.length} recommended sources`)
              : stewardText(`已只保留${scopeNames[scope]}（${enabled.length} 个${scope === "top_conferences" ? "会议" : "来源"}启用，${paused.length} 个来源暂停）`, `Kept only ${scope === "top_conferences" ? "top conferences" : "priority sources"} (${enabled.length} enabled, ${paused.length} paused)`);
          return result(summary, { enabled, paused, changed }, changed > 0);
        },
        { behavior: "immediate" },
      ),
  ),
  search_library_papers: defineTool(
    z.strictObject({
      query: label.optional(),
      readStatus: paper.shape.readStatus.optional(),
      limit: pageLimit,
    }),
    "按关键词或阅读进度查找我的文献中的论文。",
    (db, { query, readStatus, limit }) => {
      const where = and(
        query
          ? searchText(
              query,
              papers.title,
              papers.abstract,
              papers.authors,
              papers.doi,
              papers.arxivId,
            )
          : undefined,
        readStatus ? eq(papers.readStatus, readStatus) : undefined,
      );
      const items = db
        .select({
          id: papers.id,
          title: papers.title,
          authors: papers.authors,
          readStatus: papers.readStatus,
          publishedAt: papers.publishedAt,
          externalUrl: papers.externalUrl,
        })
        .from(papers)
        .where(where)
        .orderBy(desc(papers.createdAt), papers.id)
        .limit(limit)
        .all();
      const { total } = db
        .select({ total: count() })
        .from(papers)
        .where(where)
        .get()!;
      return result(
        total
          ? stewardText(`在我的文献中找到 ${total} 篇论文`, `Matching papers in your library: ${total}`)
          : stewardText("我的文献里没有符合条件的论文", "No matching papers in your library"),
        { items, total },
      );
    },
  ),
  get_latest_sync_report: defineTool(
    empty,
    "查看最近一次真实论文刷新的结果。",
    (db) => {
      const job = db
        .select()
        .from(jobs)
        .where(
          or(
            and(
              eq(jobs.kind, "fetch"),
              sql`json_extract(${jobs.payload}, '$.source') = 'connectors'`,
            ),
            and(
              eq(jobs.kind, "score"),
              sql`json_extract(${jobs.payload}, '$.source') = 'manual'`,
            ),
          ),
        )
        .orderBy(desc(jobs.createdAt), sql`rowid DESC`)
        .get();
      if (!job) return result(stewardText("还没有论文刷新记录", "No refresh history yet"), null);
      const { summary, data } = syncReport(db, job);
      return result(summary, data);
    },
  ),
  list_venues: defineTool(
    z.strictObject({ ...filters, kind: venue.shape.kind.optional() }),
    "按类型、启用状态或名称搜索学术源。",
    (db, { kind, enabled, search }) => {
      const rows = db
        .select()
        .from(venues)
        .orderBy(venues.abbr)
        .all()
        .filter(
          (row) =>
            (!kind || row.kind === kind) &&
            (enabled === undefined || row.enabled === enabled) &&
            matchesSearch(search, row.abbr, row.fullName),
        );
      return result(stewardText(`找到 ${rows.length} 个学术源`, `Sources found: ${rows.length}`), rows);
    },
  ),
  upsert_venue: defineTool(
    venueUpdate,
    "按简称新增或更新学术源。更新时仅提交需修改的字段；新来源可使用已知连接器配置。",
    (db, { abbr, ...patch }) => {
      const [current, duplicate] = findVenue(db, { abbr });
      if (duplicate)
        return toolFailure(
          stewardText(`有多个简称为 ${abbr} 的学术源，请在学术源页面选择要更新的记录`, `Multiple sources match ${abbr}. Select the one to update in the source list.`),
        );
      const changes = { ...patch, managedBy: "agent" as const };
      if (current) {
        const rank = calibrate(current.abbr);
        if ((patch.rankSystem ?? current.rankSystem) === "ccf" && rank.ccfNote)
          changes.rankValue = rank.ccfRank;
        const updated = changedFields(current, changes);
        if (!updated.length)
          return result(stewardText(`学术源 ${current.abbr} 已是所需配置`, `${current.abbr} already has these settings`), current);
        const row = db
          .update(venues)
          .set(changes)
          .where(eq(venues.id, current.id))
          .returning()
          .get();
        return result(stewardText(`已更新学术源 ${row.abbr}`, `Updated source ${row.abbr}`), row, true);
      }
      const preset = venuePresets.venues.find(
        (row) => row.abbr.toLowerCase() === abbr.toLowerCase(),
      );
      const kind = patch.kind ?? preset?.kind ?? "conference";
      const connectorType =
        patch.connectorType ??
        (preset?.kind === kind ? preset.connectorType : undefined) ??
        (kind === "preprint"
          ? "arxiv"
          : kind === "feed"
            ? "hf_papers"
            : "dblp");
      const usePreset =
        preset?.kind === kind && preset.connectorType === connectorType;
      const connectorConfig =
        patch.connectorConfig ??
        (usePreset
          ? preset.connectorConfig
          : connectorType === "dblp"
            ? {
                venueKey: `${kind === "journal" ? "journals" : "conf"}/${abbr.toLowerCase().replace(/[^a-z0-9_-]/g, "")}`,
              }
            : {});
      const input = venueInput.parse({
        abbr: preset?.abbr ?? abbr,
        fullName: patch.fullName ?? preset?.fullName ?? abbr,
        rankSystem: preset?.rankSystem,
        rankValue:
          !patch.rankSystem || preset?.rankSystem === patch.rankSystem
            ? preset?.rankValue
            : null,
        homeUrl: preset?.homeUrl,
        ...patch,
        kind,
        connectorType,
        connectorConfig,
      });
      const tier = calibrate(input.abbr);
      if (input.rankSystem === "ccf" && tier.ccfNote) input.rankValue = tier.ccfRank;
      const row = db
        .insert(venues)
        .values({ ...input, managedBy: "agent" })
        .returning()
        .get();
      const status = row.enabled ? stewardText("启用", "enabled") : stewardText("暂停", "paused");
      const rank = row.rankValue ? stewardText("，", ", ") + row.rankValue : "";
      const inferred =
        !patch.connectorConfig && !usePreset && connectorType === "dblp"
          ? stewardText("（来源地址待核实）", " (verify source URL)")
          : "";
      return result(
        stewardText(`已添加学术源 ${row.abbr}（${status}${rank}）${inferred}`, `Added source ${row.abbr} (${status}${rank})${inferred}`),
        row,
        true,
      );
    },
  ),
  toggle_venue: defineTool(
    byVenue.extend({ enabled: z.boolean() }),
    "按简称或 ID 启用或暂停学术源。",
    (db, { enabled, ...ref }) => {
      const [current, duplicate] = findVenue(db, ref);
      const name = ref.abbr ?? ref.id;
      if (duplicate)
        return toolFailure(stewardText(`有多个简称为 ${name} 的学术源，请在来源列表里选择`, `Multiple sources match ${name}. Choose one from the source list.`));
      if (!current) return toolFailure(stewardText(`未找到学术源 ${name}`, `Source not found: ${name}`));
      const action = enabled ? stewardText("启用", "enabled") : stewardText("暂停", "paused");
      if (current.enabled === enabled)
        return result(stewardText(`学术源 ${current.abbr} 已${action}`, `${current.abbr} is already ${action}`), current);
      const row = db
        .update(venues)
        .set({ enabled })
        .where(eq(venues.id, current.id))
        .returning()
        .get();
      return result(stewardText(`已${action}学术源 ${row.abbr}`, `Source ${row.abbr} ${action}`), row, true);
    },
  ),
  delete_venue: defineTool(
    byVenue,
    "按简称或 ID 删除学术源及关联年份。",
    (db, ref) => {
      const [current, duplicate] = findVenue(db, ref);
      const name = ref.abbr ?? ref.id;
      if (duplicate)
        return toolFailure(stewardText(`有多个简称为 ${name} 的学术源，请在来源列表里选择`, `Multiple sources match ${name}. Choose one from the source list.`));
      if (!current) return toolFailure(stewardText(`未找到学术源 ${name}`, `Source not found: ${name}`));
      db.delete(venues).where(eq(venues.id, current.id)).run();
      return result(stewardText(`已删除学术源 ${current.abbr}`, `Deleted source ${current.abbr}`), current, true);
    },
  ),
  add_venue_edition: defineTool(
    byVenue.extend({
      year: venueEdition.shape.year,
      sourceUri: venueEdition.shape.sourceUri.optional(),
    }),
    "给学术源添加年份，可提供该年的论文目录 URL。",
    (db, { year, sourceUri, ...ref }) => {
      const [venue, duplicate] = findVenue(db, ref);
      if (duplicate)
        return toolFailure(
          stewardText(`有多个简称为 ${ref.abbr} 的学术源，请在来源列表里选择`, `Multiple sources match ${ref.abbr}. Choose one from the source list.`),
        );
      if (!venue) return toolFailure(stewardText(`未找到学术源 ${ref.abbr ?? ref.id}`, `Source not found: ${ref.abbr ?? ref.id}`));
      const title = String(year);
      const edition = {
        venueId: venue.id,
        year,
        label: title,
        sourceUri: sourceUri ?? null,
      };
      const inserted = db
        .insert(venueEditions)
        .values(edition)
        .onConflictDoNothing()
        .returning()
        .get();
      if (inserted)
        return result(stewardText(`已为 ${venue.abbr} 添加 ${year} 年份`, `Added ${year} to ${venue.abbr}`), inserted, true);
      const where = sql`${venueEditions.venueId} = ${venue.id} AND ${venueEditions.year} = ${year} AND ${venueEditions.label} = ${title}`;
      const current = db.select().from(venueEditions).where(where).get()!;
      if (sourceUri === undefined || current.sourceUri === sourceUri)
        return result(stewardText(`${venue.abbr} 已有 ${year} 年份`, `${venue.abbr} already includes ${year}`), current);
      const row = db
        .update(venueEditions)
        .set({ sourceUri })
        .where(where)
        .returning()
        .get();
      return result(stewardText(`已更新 ${venue.abbr} ${year} 年份的目录 URL`, `Updated the proceedings URL for ${venue.abbr} ${year}`), row, true);
    },
  ),
  list_directions: defineTool(
    z.strictObject(filters),
    "列出追踪方向，可按启用状态、名称或关键词筛选。",
    (db, { enabled, search }) => {
      const rows = db
        .select()
        .from(directions)
        .orderBy(directions.name)
        .all()
        .filter(
          (row) =>
            (enabled === undefined || row.enabled === enabled) &&
            matchesSearch(search, row.name, row.slug, ...row.keywords),
        );
      return result(stewardText(`找到 ${rows.length} 个追踪方向`, `Research interests found: ${rows.length}`), rows);
    },
  ),
  upsert_direction: defineTool(
    directionUpdate,
    "按名称或标识新增或更新追踪方向。",
    (db, { name, slug, ...patch }) => {
      const [current, duplicate] = findDirection(
        db,
        slug ? { slug } : { name },
      );
      if (duplicate)
        return toolFailure(stewardText(`有多个名为 ${name} 的方向，请在研究兴趣里选择`, `Several interests match ${name}. Select one under Research interests.`));
      const changes = { name, ...patch };
      if (current) {
        const updated = changedFields(current, changes);
        if (!updated.length)
          return result(stewardText(`方向 ${current.name} 已是所需配置`, `${current.name} already has these settings`), current);
        const row = db
          .update(directions)
          .set(changes)
          .where(eq(directions.id, current.id))
          .returning()
          .get();
        return result(stewardText(`已更新方向 ${row.name}`, `Updated interest ${row.name}`), row, true);
      }
      const input = directionInput.safeParse({
        ...changes,
        slug: slug ?? directionSlug(name),
      });
      if (!input.success) return toolFailure(stewardText("请为方向提供含文字或数字的名称", "Use a name containing letters or numbers"));
      if (findDirection(db, { slug: input.data.slug }).length)
        return toolFailure(stewardText("这个方向名称已被使用，请换个名称", "This interest name is already in use"));
      const row = db.insert(directions).values(input.data).returning().get();
      return result(stewardText(`已添加方向 ${row.name}`, `Added interest ${row.name}`), row, true);
    },
  ),
  toggle_direction: defineTool(
    byDirection.extend({ enabled: z.boolean() }),
    "按名称、标识或 ID 启用或暂停方向。",
    (db, { enabled, ...ref }) => {
      const [current, duplicate] = findDirection(db, ref);
      const name = ref.name ?? ref.slug ?? ref.id;
      if (duplicate)
        return toolFailure(stewardText(`有多个名为 ${name} 的方向，请在研究兴趣里选择`, `Several interests match ${name}. Select one under Research interests.`));
      if (!current) return toolFailure(stewardText(`未找到方向 ${name}`, `Interest not found: ${name}`));
      const action = enabled ? stewardText("启用", "enabled") : stewardText("暂停", "paused");
      if (current.enabled === enabled)
        return result(stewardText(`方向 ${current.name} 已${action}`, `${current.name} is already ${action}`), current);
      const row = db
        .update(directions)
        .set({ enabled })
        .where(eq(directions.id, current.id))
        .returning()
        .get();
      return result(stewardText(`已${action}方向 ${row.name}`, `Interest ${row.name} ${action}`), row, true);
    },
  ),
  delete_direction: defineTool(
    byDirection,
    "按名称、标识或 ID 删除追踪方向。",
    (db, ref) => {
      const [current, duplicate] = findDirection(db, ref);
      const name = ref.name ?? ref.slug ?? ref.id;
      if (duplicate)
        return toolFailure(stewardText(`有多个名为 ${name} 的方向，请在研究兴趣里选择`, `Several interests match ${name}. Select one under Research interests.`));
      if (!current) return toolFailure(stewardText(`未找到方向 ${name}`, `Interest not found: ${name}`));
      db.delete(directions).where(eq(directions.id, current.id)).run();
      return result(stewardText(`已删除方向 ${current.name}`, `Deleted interest ${current.name}`), current, true);
    },
  ),
  get_research_profile: defineTool(empty, "读取当前科研画像。", (db) => {
    const row = db
      .select()
      .from(researchProfile)
      .where(eq(researchProfile.id, "local"))
      .get()!;
    return result(stewardText(`已读取科研画像。[编辑科研画像](${stewardHref("settings", undefined, "profile")})`, `Research profile loaded. [Edit profile](${stewardHref("settings", undefined, "profile")})`), row);
  }),
  update_research_profile: defineTool(
    z
      .strictObject({
        markdown: z.string().max(16_000).optional(),
        details: profileDetails.optional(),
      })
      .refine(
        ({ markdown, details }) =>
          markdown !== undefined ||
          Boolean(details && Object.keys(details).length),
        "请提供要修改的画像字段",
      ),
    "更新科研画像。未提交的字段会保留。",
    (db, { markdown, details }) => {
      const where = eq(researchProfile.id, "local");
      const current = db.select().from(researchProfile).where(where).get()!;
      const changes = {
        markdown: markdown ?? current.markdown,
        details: { ...current.details, ...details },
      };
      const fields = changedFields(current.details, changes.details);
      if (changes.markdown !== current.markdown) fields.unshift(stewardText("研究简介", "Research bio"));
      if (!fields.length) return result(stewardText("科研画像已是所需内容", "Your research profile is already up to date"), current);
      const row = db
        .update(researchProfile)
        .set(changes)
        .where(where)
        .returning()
        .get();
      return result(stewardText("已更新科研画像", "Research profile updated"), row, true);
    },
  ),
  get_workspace_summary: defineTool(
    empty,
    "统计来源、研究兴趣、待看论文和我的文献。",
    (db) => {
      const byKind = venueCounts(
        db
          .select({ kind: venues.kind, total: count() })
          .from(venues)
          .groupBy(venues.kind)
          .all(),
      );
      const enabledByKind = venueCounts(
        db
          .select({ kind: venues.kind, total: count() })
          .from(venues)
          .where(eq(venues.enabled, true))
          .groupBy(venues.kind)
          .all(),
      );
      const data = {
        venues: Object.values(byKind).reduce(
          (total, count) => total + count,
          0,
        ),
        ...byKind,
        enabledByKind,
        directions: db.select({ total: count() }).from(directions).get()!.total,
        newTriageItems: db
          .select({ total: count() })
          .from(radarItems)
          .where(eq(radarItems.triageStatus, "new"))
          .get()!.total,
        highRelevanceTriageItems: db
          .select({ total: count() })
          .from(radarItems)
          .where(
            and(
              eq(radarItems.triageStatus, "new"),
              gte(radarItems.aiScore, 65),
            ),
          )
          .get()!.total,
        savedPapers: db.select({ total: count() }).from(papers).get()!.total,
      };
      return result(
        stewardText(`已关注 ${enabledByKind.conferences} 个会议、${enabledByKind.journals} 种期刊、${enabledByKind.preprints} 个预印本平台和 ${enabledByKind.feeds} 个追踪来源。还有 ${data.newTriageItems} 篇论文待看，其中 ${data.highRelevanceTriageItems} 篇相关度较高。我的文献里有 ${data.savedPapers} 篇论文`, `Following ${enabledByKind.conferences} conferences, ${enabledByKind.journals} journals, ${enabledByKind.preprints} preprint platforms and ${enabledByKind.feeds} feeds. Papers to review: ${data.newTriageItems}, including ${data.highRelevanceTriageItems} highly relevant. Saved papers: ${data.savedPapers}`),
        data,
      );
    },
  ),
};

export const stewardToolDefinitions = Object.entries({
  ...tools,
  run_radar_sync: radarSyncTool,
}).map(([name, { description, parameters }]) => ({
  type: "function" as const,
  function: { name, description, parameters },
}));

export function executeStewardSqlTool(
  db: ToolDatabase,
  name: string,
  input: unknown,
): ToolResult {
  if (!Object.hasOwn(tools, name)) return toolFailure(stewardText("这个操作暂时无法完成", "This action is unavailable"));
  return tools[name as keyof typeof tools].execute(db, input);
}

export function executeStewardTool(
  db: ToolDatabase,
  name: string,
  input: unknown,
) {
  return name === "run_radar_sync"
    ? radarSyncTool.execute(db, input)
    : executeStewardSqlTool(db, name, input);
}
