import { writePaperNote } from "../db/note-write";
import { asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import {
  connectorType as connectorTypeSchema,
  direction as directionSchema,
  highlight as highlightSchema,
  id as idSchema,
  label,
  note as noteSchema,
  profile as profileSchema,
  venue as venueSchema,
  type Paper,
  type RadarItem,
} from "@/shared";
import { backfillStatus, pulseResponse } from "@/shared/v3";
import { storedPaper as paperSchema, storedRadarItem as radarItemSchema } from "../db/publication-links";
import { radarEntries } from "../db/schema";
import { backfillJobs } from "../pipeline/job-runner";
import { readPulse } from "../pulse";
import { listScholars, scholarFilters } from "../social";
import { normalizeArxivId, normalizeDoi } from "../connectors/dedupe";
import type { Repository } from "../db";
import { highlights, jobs, notes, papers, radarItems } from "../db/schema";
import {
  JsonRpcError,
  JsonRpcErrorCode,
  McpToolError,
  type McpResource,
  type McpResourceContent,
  type McpResourceProvider,
  type McpTool,
} from "./protocol";

function inputJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const generated = z.toJSONSchema(schema, {
    io: "input",
  }) as Record<string, unknown>;
  delete generated.$schema;
  return generated;
}

function parseInput<T>(
  schema: z.ZodType<T>,
  input: unknown,
  tool: string,
): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new JsonRpcError(JsonRpcErrorCode.InvalidParams, "Invalid params", {
      tool,
      issues: result.error.issues.map((issue) => ({
        path: issue.path.map(String).join("."),
        message: issue.message,
      })),
    });
  }
  return result.data;
}

const searchPapersInput = z.strictObject({
  query: z.string().trim().max(200).optional(),
  limit: z.int().min(1).max(100).default(20),
  readStatus: z.enum(["unread", "reading", "read", "archived"]).optional(),
  pdfStatus: z
    .enum(["none", "queued", "downloading", "ready", "failed"])
    .optional(),
});

const getPaperInput = z
  .strictObject({
    id: idSchema.optional(),
    uniqueKey: label.optional(),
    doi: label.optional(),
    arxivId: label.optional(),
  })
  .refine((value) => Boolean(value.id || value.uniqueKey || value.doi || value.arxivId), {
    message: "必须提供 id、uniqueKey、doi 或 arxivId 之一",
  });

const listTriageInput = z.strictObject({
  status: z
    .enum(["all", "new", "saved", "dismissed", "snoozed"])
    .default("new"),
  query: z.string().trim().max(200).optional(),
  minScore: z.number().min(0).max(100).optional(),
  limit: z.int().min(1).max(100).default(20),
});

const triageActionInput = z.strictObject({
  id: idSchema,
  action: z.enum([
    "save",
    "save_and_queue_pdf",
    "dismiss",
    "snooze",
    "restore",
  ]),
});

type TriageAction = z.infer<typeof triageActionInput>["action"];
const triageStatusByAction: Record<TriageAction, RadarItem["triageStatus"]> = {
  save: "saved",
  save_and_queue_pdf: "saved",
  dismiss: "dismissed",
  snooze: "snoozed",
  restore: "new",
};

const listVenuesInput = z.strictObject({
  query: z.string().trim().max(200).optional(),
  enabled: z.boolean().optional(),
  connectorType: connectorTypeSchema.optional(),
});

const listDirectionsInput = z.strictObject({
  enabled: z.boolean().optional(),
});

const pulseInput = z.strictObject({ day: z.iso.date().optional() });

const getProfileInput = z.strictObject({});

const saveNoteInput = z.strictObject({
  paperId: idSchema,
  title: label,
  markdown: z.string(),
  noteId: idSchema.optional(),
  expectedRevision: z.int().nonnegative().optional(),
});

function findPaper(
  repo: Repository,
  key: z.infer<typeof getPaperInput>,
): Paper | undefined {
  if (key.id) return repo.getPaper(key.id);
  if (key.uniqueKey) {
    return repo.db
      .select()
      .from(papers)
      .where(eq(papers.uniqueKey, key.uniqueKey))
      .get();
  }
  if (key.doi) {
    const candidates = new Set([key.doi, key.doi.toLowerCase()]);
    const normalized = normalizeDoi(key.doi);
    if (normalized) candidates.add(normalized);
    for (const value of candidates) {
      const found = repo.db
        .select()
        .from(papers)
        .where(eq(papers.doi, value))
        .get();
      if (found) return found;
    }
    return undefined;
  }
  if (key.arxivId) {
    const candidates = new Set([key.arxivId, key.arxivId.toLowerCase()]);
    const normalized = normalizeArxivId(key.arxivId);
    if (normalized) candidates.add(normalized);
    for (const value of candidates) {
      const found = repo.db
        .select()
        .from(papers)
        .where(eq(papers.arxivId, value))
        .get();
      if (found) return found;
    }
  }
  return undefined;
}

function noteRows(repo: Repository, paperId: string) {
  return z
    .array(noteSchema)
    .parse(
      repo.db
        .select()
        .from(notes)
        .where(eq(notes.paperId, paperId))
        .orderBy(desc(notes.updatedAt))
        .all(),
    );
}

function highlightRows(repo: Repository, paperId: string) {
  return z
    .array(highlightSchema)
    .parse(
      repo.db
        .select()
        .from(highlights)
        .where(eq(highlights.paperId, paperId))
        .orderBy(asc(highlights.page))
        .all(),
    );
}

function paperDetails(repo: Repository, paper: Paper) {
  return {
    paper: paperSchema.parse(paper),
    notes: noteRows(repo, paper.id),
    highlights: highlightRows(repo, paper.id),
  };
}

export function createFolioTools(repo: Repository): McpTool[] {
  return [
    {
      name: "folio_search_papers",
      description:
        "全文检索用户本地的 Folio 精读库（标题、作者、摘要、DOI），可按阅读状态或 PDF 状态过滤，返回论文记录（含读前简报与结构化元数据）。",
      inputSchema: inputJsonSchema(searchPapersInput),
      execute(raw) {
        const args = parseInput(
          searchPapersInput,
          raw,
          "folio_search_papers",
        );
        const matched = repo
          .listPapers(args.query || undefined)
          .filter((paper) => {
            if (args.readStatus && paper.readStatus !== args.readStatus) {
              return false;
            }
            if (args.pdfStatus && paper.pdfStatus !== args.pdfStatus) {
              return false;
            }
            return true;
          });
        const page = matched
          .slice(0, args.limit)
          .map((paper) => paperSchema.parse(paper));
        return {
          count: page.length,
          total: matched.length,
          papers: page,
        };
      },
    },
    {
      name: "folio_get_paper",
      description:
        "按论文 id、uniqueKey、DOI 或 arXiv id 读取精读库中的论文全貌，包含读前简报、迁移透镜、Markdown 笔记与高亮批注。",
      inputSchema: inputJsonSchema(getPaperInput),
      execute(raw) {
        const args = parseInput(getPaperInput, raw, "folio_get_paper");
        const paper = findPaper(repo, args);
        if (!paper) {
          throw new McpToolError("未找到对应的论文记录。", args);
        }
        return paperDetails(repo, paper);
      },
    },
    {
      name: "folio_list_triage",
      description:
        "列出 Folio 雷达 Triage 条目（默认仅 status=new），按 AI 推荐分与发布时间排序，可按状态、全文关键词与最低分过滤。",
      inputSchema: inputJsonSchema(listTriageInput),
      execute(raw) {
        const args = parseInput(
          listTriageInput,
          raw,
          "folio_list_triage",
        );
        const matched = repo
          .listRadar(args.query || undefined)
          .filter((item) => {
            if (args.status !== "all" && item.triageStatus !== args.status) {
              return false;
            }
            if (
              args.minScore !== undefined &&
              (item.aiScore ?? -1) < args.minScore
            ) {
              return false;
            }
            return true;
          });
        const page = matched
          .slice(0, args.limit)
          .map((item) => radarItemSchema.parse(item));
        return {
          count: page.length,
          total: matched.length,
          status: args.status,
          items: page,
        };
      },
    },
    {
      name: "folio_triage_action",
      description:
        "对 Triage 条目执行与界面一致的筛选动作：save（收入精读库）、save_and_queue_pdf（收入并排队下载 OA PDF）、dismiss（跳过）、snooze（稍后）、restore（恢复为 new）。",
      inputSchema: inputJsonSchema(triageActionInput),
      execute(raw) {
        const args = parseInput(
          triageActionInput,
          raw,
          "folio_triage_action",
        );
        const status = triageStatusByAction[args.action];
        const outcome = repo.db.transaction(
          (tx) => {
            const original = tx
              .select()
              .from(radarItems)
              .where(eq(radarItems.id, args.id))
              .get();
            if (!original) return undefined;
            let savedPaperId: string | undefined;
            if (status === "saved") {
              const now = new Date().toISOString();
              let paper = tx
                .insert(papers)
                .values({
                  radarItemId: original.id,
                  uniqueKey: original.uniqueKey,
                  title: original.title,
                  authors: original.authors,
                  abstract: original.abstract,
                  publishedAt: original.publishedAt,
                  doi: original.doi,
                  arxivId: original.arxivId,
                  externalUrl: original.externalUrl,
                  oaPdfUrl: original.oaPdfUrl,
                  citationCount: original.citationCount,
                  createdAt: now,
                  updatedAt: now,
                  metadata: {
                    source: "triage",
                    venueId: original.venueId,
                    editionId: original.editionId,
                    aiScore: original.aiScore,
                    aiTldr: original.aiTldr,
                    aiTransferNote: original.aiTransferNote,
                    matchedDirectionIds: original.matchedDirectionIds,
                  },
                })
                .onConflictDoNothing({ target: papers.uniqueKey })
                .returning()
                .get();
              if (!paper) {
                const existing = tx
                  .select()
                  .from(papers)
                  .where(eq(papers.uniqueKey, original.uniqueKey))
                  .get();
                if (!existing) return undefined;
                paper = existing;
                if (
                  paper.radarItemId !== original.id ||
                  (!paper.oaPdfUrl && original.oaPdfUrl)
                ) {
                  const updated = tx
                    .update(papers)
                    .set({
                      radarItemId: original.id,
                      oaPdfUrl: paper.oaPdfUrl ?? original.oaPdfUrl,
                    })
                    .where(eq(papers.id, paper.id))
                    .returning()
                    .get();
                  if (!updated) return undefined;
                  paper = updated;
                }
              }
              if (
                args.action === "save_and_queue_pdf" &&
                paper.oaPdfUrl &&
                (paper.pdfStatus === "none" || paper.pdfStatus === "failed")
              ) {
                tx.update(papers)
                  .set({ pdfStatus: "queued" })
                  .where(eq(papers.id, paper.id))
                  .run();
                tx.insert(jobs)
                  .values({
                    kind: "download",
                    payload: {
                      paperId: paper.id,
                      oaPdfUrl: paper.oaPdfUrl,
                    },
                  })
                  .run();
                paper =
                  tx.select().from(papers).where(eq(papers.id, paper.id)).get() ??
                  paper;
              }
              savedPaperId = paper.id;
            }
            const item = tx
              .update(radarItems)
              .set({ triageStatus: status })
              .where(eq(radarItems.id, original.id))
              .returning()
              .get();
            if (!item) return undefined;
            return {
              item,
              ...(savedPaperId ? { paperId: savedPaperId } : {}),
            };
          },
          { behavior: "immediate" },
        );
        if (!outcome) {
          throw new McpToolError("未找到对应的雷达条目。", { id: args.id });
        }
        return {
          item: radarItemSchema.parse(outcome.item),
          ...(outcome.paperId ? { paperId: idSchema.parse(outcome.paperId) } : {}),
        };
      },
    },
    {
      name: "folio_list_venues",
      description:
        "列出 Folio 追踪的学术源（会议、期刊、预印本、热榜），可按启用状态、连接器类型与关键词过滤。",
      inputSchema: inputJsonSchema(listVenuesInput),
      execute(raw) {
        const args = parseInput(
          listVenuesInput,
          raw,
          "folio_list_venues",
        );
        const query = args.query?.toLowerCase();
        const listed = repo.listVenues().filter((venue) => {
          if (args.enabled !== undefined && venue.enabled !== args.enabled) {
            return false;
          }
          if (
            args.connectorType &&
            venue.connectorType !== args.connectorType
          ) {
            return false;
          }
          if (query) {
            const haystack = [
              venue.abbr,
              venue.fullName,
              venue.rankValue ?? "",
              venue.connectorType,
            ]
              .join(" ")
              .toLowerCase();
            if (!haystack.includes(query)) return false;
          }
          return true;
        });
        return {
          count: listed.length,
          venues: listed.map((venue) => venueSchema.parse(venue)),
        };
      },
    },
    {
      name: "folio_list_directions",
      description:
        "列出 Folio 的追踪方向与评分 rubric（关键词、排除项、权重与启用状态）。",
      inputSchema: inputJsonSchema(listDirectionsInput),
      execute(raw) {
        const args = parseInput(
          listDirectionsInput,
          raw,
          "folio_list_directions",
        );
        const listed = repo.listDirections().filter((direction) => {
          if (
            args.enabled !== undefined &&
            direction.enabled !== args.enabled
          ) {
            return false;
          }
          return true;
        });
        return {
          count: listed.length,
          directions: listed.map((direction) =>
            directionSchema.parse(direction),
          ),
        };
      },
    },
    {
      name: "folio_get_profile",
      description:
        "读取 Folio 本地蒸馏科研画像（Markdown 与结构化研究主线、理论栈、技术栈、偏好与禁项）。",
      inputSchema: inputJsonSchema(getProfileInput),
      execute(raw) {
        parseInput(getProfileInput, raw, "folio_get_profile");
        const profile = repo.profile();
        if (!profile) {
          throw new McpToolError("未找到本地研究画像。");
        }
        return { profile: profileSchema.parse(profile) };
      },
    },
    {
      name: "folio_save_note",
      description:
        "为精读库中的论文新建或更新 Markdown 笔记；传入 noteId 时更新现有笔记，否则新建。",
      inputSchema: inputJsonSchema(saveNoteInput),
      execute(raw) {
        const args = parseInput(saveNoteInput, raw, "folio_save_note");
        const result = writePaperNote(repo, args.paperId, args,
          args.noteId ? { noteId: args.noteId } : "new");
        if (result.kind === "missingPaper")
          throw new McpToolError("未找到对应的论文记录。", { paperId: args.paperId });
        if (result.kind === "missingNote")
          throw new McpToolError("未找到属于该论文的笔记。", { noteId: args.noteId, paperId: args.paperId });
        if (result.kind === "conflict")
          throw new McpToolError("精读笔记已更新。", { code: "CONFLICT", revision: result.note?.revision ?? 0 });
        return { note: noteSchema.extend({ revision: z.int().positive() }).parse(result.note) };
      },
    },
    {
      name: "folio_list_scholars",
      description: "按关注状态、领域或关键词查询本地学者。",
      inputSchema: inputJsonSchema(scholarFilters),
      execute(raw) {
        const filters = parseInput(scholarFilters, raw, "folio_list_scholars");
        const scholars = listScholars(repo, filters);
        return { count: scholars.length, scholars };
      },
    },
    {
      name: "folio_get_pulse",
      description: "读取上海日期对应的本地学术动态和早报，不触发联网更新。",
      inputSchema: inputJsonSchema(pulseInput),
      execute(raw) {
        const { day } = parseInput(pulseInput, raw, "folio_get_pulse");
        return pulseResponse.parse(readPulse(repo, day));
      },
    },
    {
      name: "folio_backfill_status",
      description: "查询历史回填进度、年份分布和经典论文数量。",
      inputSchema: inputJsonSchema(getProfileInput),
      execute(raw) {
        parseInput(getProfileInput, raw, "folio_backfill_status");
        const year = sql`substr(${radarEntries.publicationDate},1,4)`;
        const { total, classics, ...byYear } = repo.db
          .select({
            total: sql<number>`count(*)`,
            classics: sql<number>`count(*) filter(where ${radarEntries.classic})`,
            "2026": sql<number>`count(*) filter(where ${year}='2026')`,
            "2025": sql<number>`count(*) filter(where ${year}='2025')`,
            "2024": sql<number>`count(*) filter(where ${year}='2024')`,
            pre2024: sql<number>`count(*) filter(where ${year}<'2024')`,
          })
          .from(radarEntries)
          .where(eq(radarEntries.stream, "backfill"))
          .get()!;
        return backfillStatus.parse({ total, classics, byYear, ...backfillJobs(repo) });
      },
    },
  ];
}

function resourceNotFound(uri: string): JsonRpcError {
  return new JsonRpcError(
    JsonRpcErrorCode.ResourceNotFound,
    `Resource not found: ${uri}`,
  );
}

function notesMarkdown(
  paper: Paper,
  listed: ReturnType<typeof noteRows>,
): string {
  const header = `# 笔记：${paper.title}\n`;
  if (listed.length === 0) return `${header}\n暂无笔记。\n`;
  return [
    header,
    ...listed.map((note) => `## ${note.title}\n\n${note.markdown}\n`),
  ].join("\n");
}

export function createFolioResources(
  repo: Repository,
): McpResourceProvider {
  function paperResources(): McpResource[] {
    return repo.listPapers().flatMap((paper) => [
      {
        uri: `folio://papers/${paper.id}`,
        name: paper.title,
        description: `${paper.authors.join(", ") || "未知作者"} · ${
          paper.publishedAt ?? "未知日期"
        }`,
        mimeType: "application/json",
      },
      {
        uri: `folio://papers/${paper.id}/brief`,
        name: `${paper.title} · 读前简报`,
        description: "画像驱动的读前简报 Markdown",
        mimeType: "text/markdown",
      },
      {
        uri: `folio://papers/${paper.id}/notes`,
        name: `${paper.title} · 笔记`,
        description: "论文 Markdown 笔记合集",
        mimeType: "text/markdown",
      },
      {
        uri: `folio://papers/${paper.id}/highlights`,
        name: `${paper.title} · 高亮`,
        description: "论文高亮与批注 JSON",
        mimeType: "application/json",
      },
    ]);
  }

  return {
    list() {
      const staticResources: McpResource[] = [
        {
          uri: "folio://profile",
          name: "研究画像",
          description: "Folio 本地研究画像（Markdown 与结构化字段）",
          mimeType: "application/json",
        },
        {
          uri: "folio://venues",
          name: "学术源",
          description: "全部追踪学术源与连接器配置",
          mimeType: "application/json",
        },
        {
          uri: "folio://directions",
          name: "追踪方向",
          description: "全部追踪方向、关键词与评分 rubric",
          mimeType: "application/json",
        },
        {
          uri: "folio://triage",
          name: "Triage 雷达收件箱",
          description: "雷达条目（按 AI 推荐分与发布时间排序）",
          mimeType: "application/json",
        },
        {
          uri: "folio://papers",
          name: "精读文库",
          description: "精读库中的全部论文记录",
          mimeType: "application/json",
        },
      ];
      return [...staticResources, ...paperResources()];
    },
    read(uri: string): McpResourceContent {
      switch (uri) {
        case "folio://profile": {
          const profile = repo.profile();
          if (!profile) throw resourceNotFound(uri);
          return {
            uri,
            mimeType: "application/json",
            text: JSON.stringify(profileSchema.parse(profile), null, 2),
          };
        }
        case "folio://venues":
          return {
            uri,
            mimeType: "application/json",
            text: JSON.stringify(
              repo.listVenues().map((venue) => venueSchema.parse(venue)),
              null,
              2,
            ),
          };
        case "folio://directions":
          return {
            uri,
            mimeType: "application/json",
            text: JSON.stringify(
              repo
                .listDirections()
                .map((direction) => directionSchema.parse(direction)),
              null,
              2,
            ),
          };
        case "folio://triage":
          return {
            uri,
            mimeType: "application/json",
            text: JSON.stringify(
              {
                items: repo
                  .listRadar()
                  .map((item) => radarItemSchema.parse(item)),
              },
              null,
              2,
            ),
          };
        case "folio://papers":
          return {
            uri,
            mimeType: "application/json",
            text: JSON.stringify(
              {
                papers: repo
                  .listPapers()
                  .map((paper) => paperSchema.parse(paper)),
              },
              null,
              2,
            ),
          };
        default:
          break;
      }
      const match = uri.match(
        /^folio:\/\/papers\/([^/?#]+)(?:\/(brief|notes|highlights))?$/,
      );
      if (!match) throw resourceNotFound(uri);
      const encodedId = match[1] ?? "";
      let paperId: string;
      try {
        paperId = decodeURIComponent(encodedId);
      } catch {
        throw resourceNotFound(uri);
      }
      const paper = repo.getPaper(paperId);
      if (!paper) throw resourceNotFound(uri);
      const section = match[2];
      if (!section) {
        return {
          uri,
          mimeType: "application/json",
          text: JSON.stringify(paperDetails(repo, paper), null, 2),
        };
      }
      if (section === "brief") {
        return { uri, mimeType: "text/markdown", text: paper.briefMd ?? "" };
      }
      if (section === "notes") {
        return {
          uri,
          mimeType: "text/markdown",
          text: notesMarkdown(paper, noteRows(repo, paper.id)),
        };
      }
      return {
        uri,
        mimeType: "application/json",
        text: JSON.stringify(
          { highlights: highlightRows(repo, paper.id) },
          null,
          2,
        ),
      };
    },
  };
}
