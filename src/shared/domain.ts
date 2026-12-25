import { z } from "zod";

export const label = z.string().trim().min(1).max(512);
export const id = label.max(128);
export const httpUrl = z.httpUrl().max(4096);
export const date = z.union([z.iso.date(), z.iso.datetime({ offset: true })]);
export const year = z.int().min(1000).max(9999);
export const count = z.int().nonnegative();
export const fields = z.record(z.string(), z.json());
const list = z.array(label);
const time = z.iso.datetime();
const timestamps = { createdAt: time, updatedAt: time };
const percent = z.number().min(0).max(100);

export const connectorType = z.enum([
  "openalex",
  "dblp",
  "openreview",
  "arxiv",
  "hf_papers",
  "custom_url",
]);
export const profile = z.strictObject({
  id: z.literal("local"),
  onboardingCompleted: z.boolean().optional(),
  totalPapersCount: count.optional(),
  markdown: z.string(),
  details: z.strictObject({
    researchLines: list,
    theories: list,
    technologies: list,
    preferences: list,
    exclusions: list,
  }),
  updatedAt: time,
});
export const venue = z.strictObject({
  id,
  abbr: label,
  fullName: label,
  kind: z.enum(["conference", "journal", "preprint", "feed"]),
  rankSystem: z.enum(["ccf", "cas", "jcr", "other"]),
  rankValue: label.nullable(),
  connectorType,
  connectorConfig: fields.refine(
    value => !globalThis.openfolio || !Object.keys(value).some(name => /^(?:api[_-]?key|token|authorization|password)$/i.test(name)),
    "请勿将密钥写入刊会配置",
  ),
  homeUrl: httpUrl.nullable(),
  logoPath: label.nullable(),
  enabled: z.boolean(),
  managedBy: z.enum(["user", "agent"]),
  ...timestamps,
});
export const venueEdition = z.strictObject({
  id,
  venueId: id,
  year,
  label,
  sourceUri: httpUrl.nullable(),
  status: z.enum(["idle", "syncing", "ready", "failed"]),
  paperCount: count,
  lastSyncedAt: time.nullable(),
  lastError: z.string().nullable(),
});
export const direction = z.strictObject({
  id,
  name: label,
  slug: label.regex(/^[\p{L}\p{N}_-]+$/u),
  color: z.string().regex(/^#[\da-f]{6}$/i),
  keywords: list,
  exclude: list,
  rubricPrompt: z.string(),
  weight: z.number().nonnegative(),
  enabled: z.boolean(),
});
export const uniqueKey = label.regex(/^(doi|arxiv|title):\S+$/);
export const doiId = z.string().max(508).regex(/^10\.\d{4,9}\/[^\s\p{Cc}]+$/u);
export const arxivIdentifier = z.string().max(128)
  .regex(/^(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7})$/i);

const publication = {
  uniqueKey,
  title: label.max(4096),
  authors: list,
  abstract: z.string().nullable(),
  publishedAt: date.nullable(),
  doi: label.nullable(),
  arxivId: label.nullable(),
  externalUrl: httpUrl.nullable(),
  oaPdfUrl: httpUrl.nullable(),
  citationCount: count.nullable(),
};
export const authorProfile = z.strictObject({
  name: label,
  openAlexId: z.string().nullable().default(null),
  orcid: z.string().nullable().default(null),
  affiliation: z.string().nullable().default(null),
  position: z.enum(["first", "middle", "last"]).default("middle"),
  isCorresponding: z.boolean().default(false),
});
export const radarItem = z.strictObject({
  id,
  ...publication,
  venueId: id.nullable(),
  editionId: id.nullable(),
  aiScore: percent.nullable(),
  aiTldr: z.string().nullable(),
  aiTransferNote: z.string().nullable(),
  matchedDirectionIds: z.array(id),
  authorProfiles: z.array(authorProfile).default([]),
  venueFullName: z.string().nullable().default(null),
  venueTier: z.string().nullable().default(null),
  triageStatus: z.enum(["new", "saved", "dismissed", "snoozed"]),
  fetchedAt: time,
});
export const paperImportance = z.literal([1, 2, 3]);
export type PaperImportance = z.infer<typeof paperImportance>;
export const DEFAULT_PAPER_IMPORTANCE = 2;
export const PAPER_IMPORTANCE = {
  1: { value: 1, stars: "★", label: "备查了解" },
  2: { value: 2, stars: "★★", label: "重点参考" },
  3: { value: 3, stars: "★★★", label: "核心必读" },
} as const;
export const PAPER_IMPORTANCE_OPTIONS = [
  PAPER_IMPORTANCE[3],
  PAPER_IMPORTANCE[2],
  PAPER_IMPORTANCE[1],
] as const;

export const paper = z.strictObject({
  id,
  ...publication,
  radarItemId: id.nullable(),
  directionIds: z.array(id).default([]),
  pdfStatus: z.enum(["none", "queued", "downloading", "ready", "failed"]),
  pdfPath: label.nullable(),
  parsedMdPath: label.nullable(),
  readStatus: z.enum(["unread", "reading", "read", "archived"]),
  readProgress: percent,
  importance: paperImportance.default(DEFAULT_PAPER_IMPORTANCE),
  briefMd: z.string().nullable(),
  transferMd: z.string().nullable(),
  metadata: fields,
  ...timestamps,
});
export const paperCollection = z.strictObject({
  id,
  name: label.max(60),
  paperIds: z.array(id),
});
export type PaperCollection = z.infer<typeof paperCollection>;

export const highlight = z.strictObject({
  id,
  paperId: id,
  page: z.int().positive(),
  rects: z
    .array(
      z.strictObject({
        x: z.number(),
        y: z.number(),
        width: z.number().positive(),
        height: z.number().positive(),
      }),
    )
    .min(1),
  text: z.string(),
  color: direction.shape.color,
  annotation: z.string().nullable(),
  kind: z.enum(["text", "area"]).default("text"),
  imagePath: z.string().nullable().default(null),
  ...timestamps,
});
export const note = z.strictObject({
  id,
  paperId: id,
  title: label,
  markdown: z.string(),
  ...timestamps,
});
export const job = z.strictObject({
  id,
  kind: z.enum(["fetch", "score", "download", "parse"]),
  status: z.enum(["pending", "running", "succeeded", "failed"]),
  payload: fields,
  attempts: count,
  lastError: z.string().nullable(),
  runAt: time,
  ...timestamps,
});
export const stewardMessage = z.strictObject({
  id,
  conversationId: id,
  role: z.enum(["user", "assistant", "system", "tool"]),
  content: z.string(),
  toolName: label.nullable(),
  toolInput: fields.nullable(),
  toolResult: z.json().nullable(),
  createdAt: time,
});

export type ConnectorType = z.infer<typeof connectorType>;
export type ResearchProfile = z.infer<typeof profile>;
export type Venue = z.infer<typeof venue>;
export type VenueEdition = z.infer<typeof venueEdition>;
export type Direction = z.infer<typeof direction>;
export type AuthorProfile = z.infer<typeof authorProfile>;
export type RadarItem = z.infer<typeof radarItem>;
export type Paper = z.infer<typeof paper>;
export type Highlight = z.infer<typeof highlight>;
export type Note = z.infer<typeof note>;
export type Job = z.infer<typeof job>;
export type StewardMessage = z.infer<typeof stewardMessage>;
